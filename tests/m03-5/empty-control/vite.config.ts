import {defineConfig} from 'vite';
export default defineConfig({root:import.meta.dirname,publicDir:false,cacheDir:process.env.QF_M03_5_CACHE,build:{target:'safari16'}});
