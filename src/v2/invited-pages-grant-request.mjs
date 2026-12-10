import {uuid} from './chat-change-resource.mjs';

export const isInvitedPagesGrantKey = key => typeof key==='string' && key.startsWith('invited-pages-') &&
  uuid(key.slice('invited-pages-'.length));

export function invitedPagesGrantPath(key) {
  if(!isInvitedPagesGrantKey(key)) throw Error('需要本次分页验收的原签发请求编号。');
  return '/data-services/applications/requests/'+key;
}
