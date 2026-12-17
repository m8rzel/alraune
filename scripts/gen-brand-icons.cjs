const fs=require('fs');
// Aufruf: node scripts/gen-brand-icons.cjs <ordner>
// Im Ordner liegen die per `npm pack` geholten und entpackten Pakete @lobehub/icons-static-svg (als lobe/package)
// und simple-icons (als si/package). Schreibt src/renderer/src/lib/brand-icons.ts neu.
const path=require('path');const base=process.argv[2]||'.';
const L=path.join(base,'lobe/package/icons/'), S=path.join(base,'si/package/icons/');
const si=JSON.parse(fs.readFileSync(path.join(base,'si/package/data/simple-icons.json'),'utf8'));
const siHex=slug=>{const e=(si.icons||si).find(i=>(i.slug||i.title.toLowerCase().replace(/[^a-z0-9]/g,''))===slug);return e?'#'+e.hex:null};
const list=[
 ['claude-code',L+'claudecode-color.svg','Claude Code','@lobehub/icons-static-svg 1.107.0 (MIT): claudecode-color','#D97757','color'],
 ['claude',L+'claude-color.svg','Claude','@lobehub/icons-static-svg 1.107.0 (MIT): claude-color','#D97757','color'],
 ['codex',L+'codex.svg','Codex','@lobehub/icons-static-svg 1.107.0 (MIT): codex','#000000','mono'],
 ['openai',L+'openai.svg','OpenAI','@lobehub/icons-static-svg 1.107.0 (MIT): openai','#000000','mono'],
 ['gemini',L+'gemini-color.svg','Google Gemini','@lobehub/icons-static-svg 1.107.0 (MIT): gemini-color','#3186FF','color'],
 ['opencode',L+'opencode.svg','OpenCode','@lobehub/icons-static-svg 1.107.0 (MIT): opencode','#000000','mono'],
 ['ollama',L+'ollama.svg','Ollama','@lobehub/icons-static-svg 1.107.0 (MIT): ollama','#000000','mono'],
 ['grok',L+'grok.svg','Grok','@lobehub/icons-static-svg 1.107.0 (MIT): grok','#000000','mono'],
 ['xai',L+'xai.svg','xAI','@lobehub/icons-static-svg 1.107.0 (MIT): xai','#000000','mono'],
 ['openrouter',S+'openrouter.svg','OpenRouter','simple-icons 16.41.0 (CC0 1.0): openrouter',siHex('openrouter'),'mono'],
 ['github',S+'github.svg','GitHub','simple-icons 16.41.0 (CC0 1.0): github',siHex('github'),'mono'],
 ['docker',S+'docker.svg','Docker','simple-icons 16.41.0 (CC0 1.0): docker',siHex('docker'),'mono'],
 ['tailscale',S+'tailscale.svg','Tailscale','simple-icons 16.41.0 (CC0 1.0): tailscale',siHex('tailscale'),'mono'],
];
let out=`// Marken-Symbole der Anbieter (viewBox 0 0 24 24), erzeugt aus den Icon-Paketen, siehe docs/MARKEN.md:
// @lobehub/icons-static-svg 1.107.0 (MIT) für KI-Anbieter, simple-icons 16.41.0 (CC0 1.0) für GitHub, Docker,
// Tailscale, OpenRouter. Marken bleiben Eigentum der Anbieter – vor einer Weitergabe der App die
// Markenrichtlinien prüfen. Nicht von Hand ändern, sondern neu erzeugen.

export interface BrandIcon {
  title: string
  /** Markenfarbe (für einfarbige Symbole; #000000 = Textfarbe) */
  hex: string
  /** mono: einfarbig, wird eingefärbt; color: mehrfarbig/mit eigener Farbe, unverändert */
  kind: 'mono' | 'color'
  /** Inneres SVG-Markup (nur path/defs/Verläufe, aus dem Paket, statisch) */
  inner: string
  source: string
}

export const BRAND_ICONS: Record<string, BrandIcon> = {
`;
for(const [id,f,title,src,hex,kind] of list){
 let s=fs.readFileSync(f,'utf8');
 let inner=s.replace(/^[\s\S]*?<svg[^>]*>/,'').replace(/<\/svg>\s*$/,'').replace(/<title>[\s\S]*?<\/title>/,'');
 if(/<script|on[a-z]+=|href=/i.test(inner)) throw new Error('unsicher: '+id);
 // Verlaufs-IDs eindeutig je Symbol
 inner=inner.replace(/lobe-icons-([a-z0-9-]+)-_R_[0-9a-z_]*_/gi,(m,a)=>'ld-'+id+'-'+a);
 if(kind==='mono') inner=inner.replace(/ fill="(?!none)[^"]*"/g,'');
 out+=`  ${JSON.stringify(id)}: { title: ${JSON.stringify(title)}, hex: ${JSON.stringify(hex||'#000000')}, kind: '${kind}', source: ${JSON.stringify(src)}, inner: ${JSON.stringify(inner)} },\n`;
}
out+='}\n';
fs.writeFileSync(path.join(__dirname,'../src/renderer/src/lib/brand-icons.ts'),out);
console.log(out.length, list.map(x=>x[0]).join(','));
