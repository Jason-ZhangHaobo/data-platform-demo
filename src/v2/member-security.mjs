export const memberSecurityScopePath = '/api/v2/security/member/scope';
export const memberSecurityQueryPath = '/api/v2/security/member/query';
export const memberSecurityExportPath = '/api/v2/security/member/export';

const fail = (status, message, code) => Object.assign(Error(message),{status,code});
const badConfig = () => fail(503,'受邀数据范围配置无效','MEMBER_SECURITY_CONFIG_INVALID');
const userID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const assetID = /^landing:[a-z][a-z0-9_]{0,62}$/;
const customerID = /^CLIENT-[0-9]{3}$/;

// The deployment owner supplies scopes. HTTP requests cannot add or change them.
export function memberSecurityScopes(env) {
  const raw=env.V2_INVITED_SECURITY_SCOPES;
  if (raw === undefined) return undefined;
  if (env.V2_LOCAL_DEVELOPMENT !== 'false' || typeof raw !== 'string' || raw.length > 4096)
    throw badConfig();
  let values;
  try { values=JSON.parse(raw); } catch { throw badConfig(); }
  if (!Array.isArray(values) || !values.length || values.length>12) throw badConfig();
  const scopes=new Map();
  for(const value of values) {
    if (!value || typeof value !== 'object' || Object.keys(value).length!==4 ||
        typeof value.userId !== 'string' || !userID.test(value.userId) || scopes.has(value.userId) ||
        typeof value.assetId !== 'string' || !assetID.test(value.assetId) ||
        typeof value.clientId !== 'string' || !customerID.test(value.clientId) ||
        typeof value.expiresAt !== 'string' || !Number.isFinite(Date.parse(value.expiresAt)) ||
        new Date(value.expiresAt).toISOString() !== value.expiresAt) throw badConfig();
    scopes.set(value.userId,Object.freeze(value));
  }
  return scopes;
}

export function requireMemberSecurityScope(scopes, session, project, now) {
  if (!session) throw fail(401,'请先登录受邀账号','AUTHENTICATION_REQUIRED');
  const scope=session.role==='VIEWER' && session.user?.projectId===project &&
    scopes.get(session.user.id);
  if (!scope || Date.parse(scope.expiresAt)<=now)
    throw fail(403,'当前账号没有有效的数据查看范围','MEMBER_SECURITY_SCOPE_REQUIRED');
  return scope;
}

const memberPaths=new Set([memberSecurityScopePath,memberSecurityQueryPath,memberSecurityExportPath]);
const sessionPaths=new Set(['/api/v2/auth/session','/api/v2/auth/logout',
  '/api/v2/auth/password','/api/v2/auth/login']);
export const isMemberSecurityPath = path => memberPaths.has(path);
export const isMemberSecurityReadAction = path => path===memberSecurityQueryPath || path===memberSecurityExportPath;
export function restrictMemberSecurityReader(scopes, session, path) {
  if (scopes && session?.role==='VIEWER' && path.startsWith('/api/v2/') &&
      !memberPaths.has(path) && !sessionPaths.has(path))
    throw fail(403,'受邀查看账号只能访问分配的数据页','MEMBER_SECURITY_ROUTE_DENIED');
}
