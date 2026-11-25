import { resolve } from 'node:path'
import { defineConfig, loadEnv } from 'vite'
import { markdownAssistantPlugin } from './server/model-assistant.ts'

const localEditor = { host: '127.0.0.1', port: 4178, strictPort: true }

export default defineConfig(({ mode }) => ({
  base: './',
  build: { rollupOptions: { input: { editor: resolve('index.html'), diagnostics: resolve('dev.html') } } },
  define: {
    __VUE_OPTIONS_API__: true,
    __VUE_PROD_DEVTOOLS__: false,
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
  },
  server: localEditor,
  preview: localEditor,
  plugins: [markdownAssistantPlugin(
    mode === 'test' ? {} : loadEnv(mode, process.cwd(), 'MARKDOWN_AI_'),
    mode === 'test' ? undefined : resolve('.env.model-connections.local.json'),
  )],
}))
