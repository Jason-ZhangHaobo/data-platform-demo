export type PublicationHistoryEvidence = {
  releaseStatus: string;
  monitoring: "MATCHED" | "NEEDS_ATTENTION" | "UNCONFIRMED";
  batches: {sequence: number; status: string; schedulerTriggered: boolean}[];
  openAlerts: number;
  consumption?: {
    batches: {
      sequence: number;
      status: "READ" | "UNAVAILABLE" | "TRUNCATED";
      services: {type: string; observedCalls: number; revokedCalls: number; completePaginationCalls: number}[];
    }[];
  };
};

export function comparePublicationHistoryEvidence(value: unknown, source: Record<string, string | number>,
  publication: {batchIds: readonly [string, string]}, savedConsumption: undefined, invalid: () => never): PublicationHistoryEvidence;
