export interface AccountActionState {
  ok: boolean;
  message?: string;
  fieldErrors?: Record<string, string>;
  savedAt?: number;
}
