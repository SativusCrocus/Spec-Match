import {copyFileSync, mkdirSync, writeFileSync} from 'node:fs'
import {ATLANTIC_DIESEL_COQ_TEXT, MARINE_BUNKER_COQ_TEXT} from './dist/demos.js'
mkdirSync('public/extractor', {recursive:true})
for (const file of ['index.html','desk.css','desk.js','vessel.svg','flow.svg','tour.mp4','poster.jpg'])
  copyFileSync('web/'+file,'public/'+file)
for (const mod of ['blending','specs','types','extractor/pdfjs-worker','extractor/ocr-fallback'])
  copyFileSync('dist/'+mod+'.js','public/'+mod+'.js')
for (const file of ['pdf.min.mjs','pdf.worker.min.mjs'])
  copyFileSync('node_modules/pdfjs-dist/build/'+file,'public/'+file)
copyFileSync('node_modules/pdfjs-dist/LICENSE','public/pdfjs-LICENSE.txt')
writeFileSync('public/examples.js','export default '+JSON.stringify([ATLANTIC_DIESEL_COQ_TEXT,MARINE_BUNKER_COQ_TEXT]))
