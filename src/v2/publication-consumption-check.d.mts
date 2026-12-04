export function fundPublicationPairStatus(external: unknown, agent: unknown,
  runs: {id: string; sequence: number; finishedAt?: string}[]): ("COMPLETE" | "PENDING" | "UNCONFIRMED")[];
