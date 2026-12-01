(() => {
  let failure = false;
  let waiting = false;
  let stopped = false;
  let recovery;
  let message;

  function update() {
    const root = document.getElementById("root");
    if (!root || stopped) return;
    const preview = root.querySelector(".agent-startup-preview");
    if ([...root.children].some(child => child !== preview && child !== recovery)) {
      stopped = true;
      clearTimeout(deadline);
      observer.disconnect();
      document.removeEventListener("error", assetError, true);
      recovery?.remove();
      return;
    }
    if (!failure && !waiting) return;
    if (!recovery) {
      recovery = document.createElement("div");
      recovery.dataset.workbenchEntryRecovery = "";
      recovery.style.cssText = "box-sizing:border-box;max-width:880px;margin:16px auto;padding:16px;border:1px solid #dce4db;border-radius:12px;background:#f8fbf7;color:#19332a;font:16px system-ui,sans-serif";
      message = document.createElement("p");
      message.setAttribute("role", "status");
      message.style.margin = "0 0 12px";
      const reload = document.createElement("button");
      reload.type = "button";
      reload.textContent = "重新加载工作台";
      reload.style.cssText = "padding:10px 14px;border:1px solid #14694e;border-radius:8px;background:#14694e;color:white;font:inherit;cursor:pointer";
      reload.addEventListener("click", () => location.reload());
      recovery.append(message, reload);
    }
    const text = failure ? "工作台资源未能加载。可重新加载当前页面。" : "工作台加载时间较长。可稍候或重新加载。";
    if (message.textContent !== text) message.textContent = text;
    const target = preview ?? root;
    if (preview) {
      const status = preview.querySelector('[role="status"]');
      if (status && status.textContent !== "公开样例可继续使用。") status.textContent = "公开样例可继续使用。";
    }
    if (recovery.parentElement !== target) target.append(recovery);
  }

  function assetError(event) {
    if (event.target?.id !== "shuduo-workbench-entry") return;
    failure = true;
    update();
  }

  const deadline = setTimeout(() => {
    waiting = true;
    update();
  }, 6000);
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("error", assetError, true);
})();
