const fs=require('fs');
// Usage: node scripts/gen-brand-icons.cjs <folder>
// The folder contains the packages @lobehub/icons-static-svg (as lobe/package) and simple-icons (as si/package),
// fetched with `npm pack` and unpacked. Rewrites src/renderer/src/lib/brand-icons.ts.
const path=require('path');const base=process.argv[2]||'.';
const L=path.join(base,'lobe/package/icons/'), S=path.join(base,'si/package/icons/');
const si=JSON.parse(fs.readFileSync(path.join(base,'si/package/data/simple-icons.json'),'utf8'));
const siHex=slug=>{const e=(si.icons||si).find(i=>(i.slug||i.title.toLowerCase().replace(/[^a-z0-9]/g,''))===slug);return e?'#'+e.hex:null};
const list=[
 ['ollama',L+'ollama.svg','Ollama','@lobehub/icons-static-svg 1.107.0 (MIT): ollama','#000000','mono'],
 ['openrouter',S+'openrouter.svg','OpenRouter','simple-icons 16.41.0 (CC0 1.0): openrouter',siHex('openrouter'),'mono'],
 ['github',S+'github.svg','GitHub','simple-icons 16.41.0 (CC0 1.0): github',siHex('github'),'mono'],
 ['docker',S+'docker.svg','Docker','simple-icons 16.41.0 (CC0 1.0): docker',siHex('docker'),'mono'],
 ['tailscale',S+'tailscale.svg','Tailscale','simple-icons 16.41.0 (CC0 1.0): tailscale',siHex('tailscale'),'mono'],
];
let out=`// Brand symbols of services (viewBox 0 0 24 24), generated from the icon packages, see docs/BRANDING.md:
// @lobehub/icons-static-svg 1.107.0 (MIT) for Ollama, simple-icons 16.41.0 (CC0 1.0) for GitHub, Docker, Tailscale,
// OpenRouter. The agents (Claude Code, Codex, Gemini, OpenCode, Grok) and their makers have no logo here on purpose:
// they are shown with neutral initials (HARNESS_INITIALS). Do not edit by hand, regenerate instead.

export interface BrandIcon {
  title: string
  /** Brand color (for monochrome icons; #000000 = text color) */
  hex: string
  /** mono: single color, gets tinted; color: multicolor/own color, unchanged */
  kind: 'mono' | 'color'
  /** Inner SVG markup (only path/defs/gradients, from the package, static) */
  inner: string
  source: string
}

export const BRAND_ICONS: Record<string, BrandIcon> = {
`;
for(const [id,f,title,src,hex,kind] of list){
 let s=fs.readFileSync(f,'utf8');
 let inner=s.replace(/^[\s\S]*?<svg[^>]*>/,'').replace(/<\/svg>\s*$/,'').replace(/<title>[\s\S]*?<\/title>/,'');
 if(/<script|on[a-z]+=|href=/i.test(inner)) throw new Error('unsicher: '+id);
 // Gradient IDs unique per icon
 inner=inner.replace(/lobe-icons-([a-z0-9-]+)-_R_[0-9a-z_]*_/gi,(m,a)=>'ld-'+id+'-'+a);
 if(kind==='mono') inner=inner.replace(/ fill="(?!none)[^"]*"/g,'');
 out+=`  ${JSON.stringify(id)}: { title: ${JSON.stringify(title)}, hex: ${JSON.stringify(hex||'#000000')}, kind: '${kind}', source: ${JSON.stringify(src)}, inner: ${JSON.stringify(inner)} },\n`;
}
out+='}\n';
fs.writeFileSync(path.join(__dirname,'../src/renderer/src/lib/brand-icons.ts'),out);
console.log(out.length, list.map(x=>x[0]).join(','));
