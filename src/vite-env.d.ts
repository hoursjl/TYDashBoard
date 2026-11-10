/// <reference types="vite/client" />

declare global {
  interface Window {
    desktopBoard?: {
      getState: () => Promise<unknown>;
      saveState: (state: unknown) => Promise<unknown>;
      saveWorkspace: (workspace: unknown) => Promise<unknown>;
      setWorkspaceBlur: (id: string, enabled: boolean) => Promise<{ ok: boolean; enabled: boolean; state?: unknown; unchanged?: boolean }>;
      setWorkspaceBounds: (id: string, bounds: { x: number; y: number; width: number; height: number }) => Promise<boolean>;
      setWorkspaceVisualRegion: (id: string, region: { enabled: boolean; x: number; y: number; width: number; height: number; radius?: number }) => Promise<boolean>;
      previewWorkspaceBounds: (id: string, bounds: { x: number; y: number; width: number; height: number }) => Promise<boolean>;
      beginWorkspaceInteraction: (id: string) => Promise<boolean>;
      getAlignmentModel: () => Promise<unknown>;
      endWorkspaceInteraction: () => Promise<boolean>;
      getAutoStart: () => Promise<boolean>;
      setAutoStart: (enabled: boolean) => Promise<boolean>;
      setDesktopMode: (enabled: boolean) => Promise<boolean>;
      openManager: () => Promise<boolean>;
      openArchive: () => Promise<boolean>;
      exportData: (payload: { format: "json" | "csv"; content: string }) => Promise<{ canceled: boolean; filePath?: string }>;
      showItemInFolder: (filePath: string) => Promise<boolean>;
      quit: () => Promise<boolean>;
      onStateChanged: (listener: (state: unknown) => void) => () => void;
      onReminderDue: (listener: (payload: { workspaceId: string; noteId: string }) => void) => () => void;
      onAlignmentChanged: (listener: (model: unknown) => void) => () => void;
      onWorkspaceBackdrop: (listener: (payload: { workspaceId: string; dataUrl: string }) => void) => () => void;
    };
  }
}

export {};
