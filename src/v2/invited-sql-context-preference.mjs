export const assetSummaryPreference='include="asset-summary"';
const taskContext=/^\/agent\/tasks\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/chat-context(?:\?[^#]*)?$/;

export function invitedTaskReadHeaders(method,path){
  return method==='GET' && taskContext.test(path) ? {Prefer:assetSummaryPreference} : {};
}
