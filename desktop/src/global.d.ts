export {};

declare global {
  interface Window {
    rental?: RentalDesktopApi;
  }

  interface RentalFieldDefinition {
    label: string;
    type: "text" | "password" | "select" | "boolean" | "file";
    pattern?: string;
    choices?: string[];
  }

  interface RentalCommandDefinition {
    group: string;
    key: string;
    label: string;
    write: boolean;
    required: string[];
    optional: string[];
    positional: boolean;
    advanced?: boolean;
  }

  interface RentalCatalog {
    fields: Record<string, RentalFieldDefinition>;
    commands: Record<string, RentalCommandDefinition>;
  }

  interface RentalUpdateState {
    status:
      | "idle"
      | "checking"
      | "downloading"
      | "ready"
      | "installing"
      | "current"
      | "error"
      | "disabled"
      | string;
    version?: string;
    progress?: number;
    message?: string;
  }

  interface RentalDesktopInfo {
    version: string;
    platform: string;
    project: string;
    catalog: RentalCatalog;
    updater: RentalUpdateState;
    busy: boolean;
  }

  interface RentalRunRequest {
    project: string;
    command: string;
    values: Record<string, string | boolean>;
    apply?: boolean;
  }

  interface RentalRunResult {
    code: number;
    cancelled?: boolean;
    error?: string;
    message?: string;
    [key: string]: unknown;
  }

  interface RentalChallenge {
    challengeId: string;
    phrase: string;
  }

  interface RentalLoginResult {
    code: number;
    cancelled?: boolean;
    accountEmail?: string;
    alreadySignedIn?: boolean;
    error?: string;
  }

  type RentalEvent =
    | { type: "output"; text: string }
    | ({ type: "confirmation" } & RentalChallenge)
    | { type: "busy"; busy: boolean }
    | ({ type: "result" } & Partial<RentalRunResult>)
    | ({ type: "update" } & Partial<RentalUpdateState>);

  interface RentalDesktopApi {
    getInfo(): Promise<RentalDesktopInfo>;
    run(request: RentalRunRequest): Promise<RentalRunResult>;
    confirm(request: { challengeId: string; text: string }): Promise<boolean>;
    cancel(): Promise<boolean>;
    login(request: { reauth: boolean }): Promise<RentalLoginResult>;
    chooseFile(kind: string): Promise<string | null>;
    openOfficial(key: string): Promise<void>;
    checkForUpdates(): Promise<void>;
    installUpdate(): Promise<void>;
    onEvent(callback: (event: RentalEvent) => void): () => void;
  }
}
