#!/bin/sh
cd "$(dirname "$0")"
python3 - <<'PY'
s=open('src/page.html').read()
s=s.replace('__HERO_SVG__',open('src/hero.svg').read())
import base64,re
logo=re.sub(r'<!--.*?-->','',open('src/logo.svg').read()).strip()
s=s.replace('__LOGO_SVG__',logo.replace('<svg ','<svg class="logo" aria-hidden="true" ',1))
s=s.replace('__LOGO_URI__','data:image/svg+xml;base64,'+base64.b64encode(logo.encode()).decode())
js=''.join('<script>\n'+open('src/'+f).read().replace('</script','<\\/script')+'\n</script>\n' for f in ['bbl.js','sim.js','analyze.js','model.js','cli.js','esc.js','rec.js','usb.js','app.js'])
s=s.replace('__SCRIPTS__',js)
s=s.replace('__VERSION__',open('VERSION').read().strip())
import os
gc=open('goatcounter.txt').read().strip() if os.path.exists('goatcounter.txt') else ''
an=('<script>if(location.protocol==="https:"&&!/claude|anthropic/.test(location.hostname)){var g=document.createElement("script");g.async=1;g.dataset.goatcounter="https://'+gc+'.goatcounter.com/count";g.src="https://gc.zgo.at/count.js";document.head.appendChild(g)}</script>') if gc else ''
s=s.replace('__ANALYTICS__',an)
os.makedirs('dist',exist_ok=True)
open('dist/index.html','w').write(s)
print(len(s))
PY
