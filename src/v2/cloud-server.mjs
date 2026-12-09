import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFcIngress } from "./fc-ingress.mjs";
import { assertV2RequestScope } from "./request-scope.mjs";
import { serveV2Static } from "./static-response.mjs";

const cloudIngress = env => createFcIngress({
  publicHttpEnabled: env.V2_FC_PUBLIC_HTTP_ENABLED === "true",
  publicReadOnly: env.V2_FC_PUBLIC_READ_ONLY !== "false",
  memberSecurityEnabled: env.V2_INVITED_SECURITY_SCOPES !== undefined,
});
const loadApplicationModule = () => import("./cloud-application.mjs");

export async function createCloudV2Application(env = process.env, options = {}) {
  return createCloudApplication(env, options, loadApplicationModule);
}

async function createCloudApplication(env, options, loadApplication) {
  if (env.V2_BOOTSTRAP_ADMIN_PASSWORD)
    throw new Error("云端禁止注入管理员明文密码，请仅配置V2_BOOTSTRAP_ADMIN_PASSWORD_HASH");
  const importStarted = performance.now();
  const module = await loadApplication();
  const applicationModuleLoadMs = Math.round(performance.now() - importStarted);
  const result = await module.createCloudV2Application(env, {...options, ingress:options.ingress ?? cloudIngress(env)});
  return {...result, timing:{...result.timing, applicationModuleLoadMs,
    elapsedMs:Math.round(performance.now() - importStarted)}};
}

const startupAsset = /^\/v2\/assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.(?:js|css|svg|woff2?)$/;
const startupIdentityPath = "/api/v2/status?include=session";
const startupIdentityWaitMs = 2800;
// Leave capacity for the public files, other reads and the recovered handler.
const maxStartupIdentityWaiters = 2;
function startupResponse(res, status, payload, retryAfter) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...(retryAfter === undefined ? {} : { "Retry-After": String(retryAfter) }),
  });
  res.end(JSON.stringify(payload));
}

export function startCloudV2Listener(env = process.env, {
  port = Number(env.FC_CUSTOM_LISTEN_PORT ?? env.PORT ?? 9000),
  host = env.V2_HOST ?? env.HOST ?? "0.0.0.0",
  loadApplication = loadApplicationModule,
  retryClock = () => performance.now(),
  ...options
} = {}) {
  const server = createServer();
  const publicHttpEnabled = env.V2_FC_PUBLIC_HTTP_ENABLED === "true",
    publicReadOnly = env.V2_FC_PUBLIC_READ_ONLY !== "false";
  const ingress = cloudIngress(env);
  const earlyRead = publicHttpEnabled && publicReadOnly && !env.V2_BOOTSTRAP_ADMIN_PASSWORD;
  let app, runtime, restoring, retryAt, failures = 0, stopped = false, closing;
  const identityWaiters = new Set();
  const releaseIdentityWaiters = () => {
    for (const finish of identityWaiters) finish();
  };
  const waitForStartupIdentity = res => {
    if (res.destroyed || identityWaiters.size >= maxStartupIdentityWaiters) return;
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timeout);
        res.off("close", finish);
        identityWaiters.delete(finish);
        resolve();
      };
      const timeout = setTimeout(finish, startupIdentityWaitMs);
      timeout.unref?.();
      identityWaiters.add(finish);
      res.once("close", finish);
    });
  };
  const listen = () => new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => { server.off("error", reject); resolve(); });
  });
  const stopListening = async force => {
    if (!server.listening) return;
    const closed = new Promise(resolve => server.close(resolve));
    if (force) server.closeAllConnections();
    await closed;
  };
  const dispose = async runtime => {
    if (!runtime) return;
    runtime.app.dispose();
    await runtime.stateCoordinator.closeReplicated({ closeDataStores: true });
  };
  function restore() {
    restoring = (async () => {
      try {
        runtime = await createCloudApplication(env, { ...options, ingress, httpServer: server }, loadApplication);
        if (!earlyRead && !stopped) await listen();
        if (!stopped) app = runtime.app;
        retryAt = undefined;
        return runtime;
      } catch (error) {
        // Only the known transient MySQL open failure can leave the public
        // listener running. A bad configuration or invalid snapshot fails closed.
        if (earlyRead && error?.code === "MYSQL_CONNECT_RETRIES_EXHAUSTED" && error.transient === true) {
          retryAt = retryClock() + Math.min(60_000 * 2 ** Math.min(failures++, 3), 300_000);
          return undefined;
        }
        await stopListening(true);
        await dispose(runtime).catch(() => {});
        runtime = undefined;
        throw error;
      } finally {
        restoring = undefined;
        releaseIdentityWaiters();
      }
    })();
    return restoring;
  }
  const ready = (async () => {
    // The public shell needs only the HTTP boundary and static renderer.
    if (earlyRead) await listen();
    if (!stopped) return restore();
  })();
  const opening = async (req, res) => {
    const started = performance.now();
    try {
      const channel = ingress.assertRequest(req);
      assertV2RequestScope(req, { env, local: false });
      const path = req.url.split("?", 1)[0];
      const staticFile = path === "/v2" || path === "/v2/" || startupAsset.test(path);
      const catalog = path === "/api/v2/contexts";
      const publicOpeningRead = earlyRead && channel === "HTTP" && req.method === "GET" && (staticFile || catalog);
      const client = req.headers["x-shuduo-client"];
      const startupIdentityRead = earlyRead && channel === "HTTP" && req.method === "GET" &&
        req.headers.authorization === undefined && (
          (req.url === startupIdentityPath && client === "workbench") ||
          (req.url === "/api/v2/auth/session" && client === "cli" && req.headers.cookie === undefined)
        );
      // These responses contain only the shared shell, assets or built-in
      // fixtures. Session-bearing requests receive those same public bytes.
      if (!stopped && publicOpeningRead && req.headers.authorization === undefined) {
        if (catalog) {
          const { publicV2Contexts, servePublicAgentContext } = await import("./context.mjs");
          if (servePublicAgentContext(req, res)) return;
          return startupResponse(res, 200, publicV2Contexts());
        }
        return await serveV2Static(res, options.root ?? process.cwd(), path, req.headers["accept-encoding"], {started,phase:"opening"});
      }
      // Static browsing never polls MySQL. At most one new restoration is
      // started by an admitted identity read or a returning FC event.
      if (!stopped && !restoring && retryAt !== undefined && retryClock() >= retryAt &&
          (startupIdentityRead || channel === "EVENT")) void restore().catch(() => {});
      // Marked events and public reads carrying explicit authorization use
      // the recovered application.
      if (!stopped && (channel === "EVENT" || publicOpeningRead)) {
        await (restoring ?? ready);
        if (!stopped && app && !res.destroyed) return app.dispatchRequest(req, res);
      }
      if (!stopped && startupIdentityRead && (restoring || retryAt === undefined)) {
        await waitForStartupIdentity(res);
        if (!stopped && app && !res.destroyed) return app.dispatchRequest(req, res);
      }
      if (!stopped && retryAt !== undefined && !restoring) {
        return startupResponse(res, 503, { code: "CLOUD_STARTUP_UNAVAILABLE",
          message: "项目存储暂不可用。可继续浏览公开样例，恢复后再读取服务与身份。" },
        Math.max(1, Math.ceil((retryAt - retryClock()) / 1000)));
      }
      return startupResponse(res, 503, { code: "CLOUD_STARTUP_PENDING", message: "服务正在恢复，请稍候。" }, 1);
    } catch (error) {
      return startupResponse(res, error.status ?? 503, {
        code: error.code ?? "CLOUD_STARTUP_UNAVAILABLE",
        message: error.status ? error.message : "服务尚未就绪",
      });
    }
  };
  server.on("request", (req, res) => {
    if (app && !stopped) app.dispatchRequest(req, res);
    else void opening(req, res);
  });
  const close = () => closing ??= (async () => {
    stopped = true;
    releaseIdentityWaiters();
    const activeRestore = restoring ?? ready;
    await stopListening(!app);
    await activeRestore.catch(() => undefined);
    await stopListening(true);
    await dispose(runtime);
  })();
  return { server, ready, close };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const listener = startCloudV2Listener();
  const shutdown = () => void listener.close().catch(() => { process.exitCode = 1; });
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  const runtime = await listener.ready, address = listener.server.address();
  if (runtime && address) {
    process.stdout.write(`Shuduo V2 cloud server ready on ${address.address}:${address.port}\n`);
    process.stdout.write(JSON.stringify({ event: "CLOUD_STARTUP_READY", ...runtime.timing }) + "\n");
  } else if (address) {
    process.stdout.write(JSON.stringify({ event: "CLOUD_PUBLIC_PREVIEW_ONLY", code: "CLOUD_STARTUP_UNAVAILABLE" }) + "\n");
  }
}
