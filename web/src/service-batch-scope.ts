import type {ServiceSourceBinding} from "./service-source-binding.ts";
import {nativePublicationLocation,publicationBinding,readNativeSyncPublication} from "../../src/v2/native-sync-publication-client.mjs";
import type {NativeSyncPublicationRequest} from "../../src/v2/native-sync-publication-client.mjs";

function nativeMonitorRequest(url: URL, binding?: ServiceSourceBinding): NativeSyncPublicationRequest | undefined {
  if (url.hash !== "#agent-services" || url.searchParams.get("module") !== "agent-center" ||
      binding?.scope !== "LOCAL_TEST_ONLY" || binding.sourceKind !== "AGENT") return;
  const values = url.searchParams.getAll("sync_release");
  if (values.length !== 1 || values[0].length > 2048) return;
  try {
    const request = JSON.parse(values[0]);
    const original = publicationBinding(request);
    if (original.taskId === binding.taskId && original.packageDigest === binding.packageDigest) return request;
  } catch { /* Ignore malformed recovery data. */ }
}

// An optional batch pin narrows an existing Agent publication binding.
export function serviceBatchFromLocation(href: string, binding?: ServiceSourceBinding): string | null | undefined {
  const url = new URL(href), query = url.searchParams;
  const values = query.getAll("release_batch");
  if (!values.length) return url.hash === "#agent-services" ? null : undefined;
  const [batch] = values;
  const inAgent = nativeMonitorRequest(url,binding) &&
    query.getAll("service_plan_batch").length === 1 && query.get("service_plan_batch") === batch;
  if (values.length !== 1 || query.getAll("module").length !== 1 || (query.get("module") !== "services" && !inAgent) || binding?.sourceKind !== "AGENT" ||
      (binding.scope !== "PRIVATE_CLOUD_TEST" && binding.scope !== "LOCAL_TEST_ONLY") || !binding.runId || !binding.revisionId ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(batch)) return null;
  return batch;
}

export function nativeMonitorReturnHref(href: string, binding: ServiceSourceBinding) {
  const url = new URL(href), request = nativeMonitorRequest(url,binding);
  if (!request) return;
  url.search = new URLSearchParams({ module:"agent-center", task:request.taskId }).toString();
  url.hash = "agent-delivery";
  return nativePublicationLocation(url.href,request);
}

export async function verifyNativeServiceMonitor(href:string, binding:ServiceSourceBinding|undefined, batch:string|null|undefined,
  read:(path:string)=>Promise<unknown>) {
  const request=nativeMonitorRequest(new URL(href),binding);
  if(!request)return;
  const {monitor}=await readNativeSyncPublication({request:read},request);
  if(!monitor?.completed||monitor.releaseId!==binding?.releaseId||!monitor.runs.some(run=>run.id===batch))
    throw Error("所选批次与原发布监控不一致，请返回监控核对。");
}
