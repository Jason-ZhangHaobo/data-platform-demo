type GrantStatus = { id: string; status: "ACTIVE" | "EXPIRED" | "REVOKED" };
type Client = { request(path: string, options?: { method: "POST"; body: object }): Promise<unknown> };
export function readServiceApplicationStatus(client: Client, id: string): Promise<GrantStatus>;
export function revokeServiceApplication(client: Client, id: string): Promise<GrantStatus>;
