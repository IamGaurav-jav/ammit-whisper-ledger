/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CLOUD_STT_PROVIDER?: string;
  readonly VITE_WISPR_API_KEY?: string;
  readonly VITE_OPENAI_API_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
