declare module "*/wallet-custody.mjs" {
  export function loadRole(role: string): {
    role: string;
    address: string;
    file: string;
    keystore: unknown;
    privateKey: `0x${string}`;
    password: string | null;
    created: boolean;
  } | null;
  export function statusRecords(): Array<{ role: string; label: string; keystore: string; keychain: string; status: string; address?: string }>;
}
