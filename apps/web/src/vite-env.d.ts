/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_KOVE_BUILD_COMMIT?: string;
  readonly VITE_KOVE_WORKTREE?: "clean" | "dirty" | "unknown";
}
