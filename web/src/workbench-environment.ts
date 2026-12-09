type Status = {
  mode?: string;
  dataServices?: { privateEnabled?: boolean; localSourcesEnabled?: boolean; scope?: string };
};
type Session = { authenticated?: boolean; permissions?: string[] };

// Preview metadata restricts the temporary transport. It is not evidence that
// a backend is local, available, or writable; the API still enforces authority.
export function workbenchEnvironment(status?: Status, preview = { privatePreview: false, privateServicesPreview: false }) {
  const local = status?.mode === "LOCAL_DEVELOPMENT" && !preview.privatePreview;
  const cloud = status?.mode === "PUBLIC_INVITATION";
  const cloudServices = cloud && status?.dataServices?.privateEnabled === true
    && status.dataServices.scope === "PRIVATE_CLOUD_TEST";
  const localSources = local && status?.dataServices?.localSourcesEnabled === true
    && status.dataServices.scope === "LOCAL_TEST_ONLY";
  const servicesAvailable = (local || cloudServices) && (!preview.privatePreview || preview.privateServicesPreview);
  return {
    runtimeMode: local ? "LOCAL_DEVELOPMENT" as const : cloud ? "PUBLIC_INVITATION" as const : undefined,
    servicesAvailable,
    agentServiceHandoffAvailable: servicesAvailable && (cloudServices || localSources),
    cloudServices,
    cloudAccess: preview.privatePreview ? "private-preview" as const : "invited" as const,
    localManualDeliveryAvailable: local,
    unavailableReason: !status ? "正在确认服务端能力…" : "当前服务未启用数据服务能力；不会回退到本机接口。",
  };
}

export function mayWriteServices(status: Status | undefined, session: Session) {
  if (status?.mode === "LOCAL_DEVELOPMENT") return true;
  return status?.mode === "PUBLIC_INVITATION" && session.authenticated === true
    && (session.permissions?.includes("*") === true || session.permissions?.includes("SERVICES") === true);
}

export function agentDevelopmentReadiness(status?:{mode?:string;model?:{configured?:boolean};spark?:{available?:boolean};agentDevelopment?:{durableEnabled?:boolean}}){
  if(!status)return {ready:false,reason:"正在读取服务状态；不会自动提交。"};
  if(status.mode!=="LOCAL_DEVELOPMENT"&&status.agentDevelopment?.durableEnabled!==true)return {ready:false,reason:"当前服务尚未启用持久 Agent；历史任务仍可读取。"};
  if(status.model?.configured!==true)return {ready:false,reason:"模型尚未配置，请到平台设置连接个人项目的模型服务；历史任务仍可读取。"};
  if(status.spark?.available!==true)return {ready:false,reason:"Spark 执行环境尚未就绪；历史任务仍可读取。"};
  return {ready:true,reason:"可以提交任务，实际连接与结果以本次执行为准。"};
}
