export const MODES: string[];
export function startMockProvider(options: {
  port?: number;
  clientId: string;
  clientSecret: string;
  slowMs?: number;
}): Promise<{
  mode: string;
  user: { sub: string; name: string; groups: string[] };
  exchanges: number;
  issuer: string;
  setMode(mode: string): Promise<void>;
  close(): Promise<void>;
}>;
