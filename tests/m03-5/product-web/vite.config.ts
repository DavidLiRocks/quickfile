import {defineConfig} from 'vite';
import path from 'node:path';
export default defineConfig({root:import.meta.dirname,publicDir:path.resolve(import.meta.dirname,'../../../public'),cacheDir:process.env.QF_M03_5_CACHE,
  define:{__QUICKFILE_ACCEPTANCE__:'false'},build:{target:'safari16',manifest:true},worker:{format:'es'}});
