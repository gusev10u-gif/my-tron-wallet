export type Notifier = (text: string, opts?: { txHash?: string }) => Promise<void>;
