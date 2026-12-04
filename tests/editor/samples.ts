import type { FormatLanguage } from '../../src/formatters/contracts';
export const samples: Record<FormatLanguage, string> = {
  json: '{"z":9007199254740993123456789,"a":1.2300000000000001e+399,"z":-0,"中文":"😀"}',
  xml: '<?xml version="1.0"?><root z="2" a="1"><list><x/></list><p>Hello <b>中文</b> tail &amp; more</p><c><![CDATA[x < y]]></c><s xml:space="preserve"> <x/>  </s></root>',
  javascript: '// 中文注释\nconst x={a:1,b:"😀"};globalThis.__user_code_ran__=true;',
  jsx: 'const Card=()=> <main title="中文">Hello <b>😀</b></main>;',
  typescript: 'interface Item{id:number;name:string};const x:Item={id:1,name:"中文"};',
  tsx: 'const Card=(p:{name:string})=><main>{p.name}</main>;',
  css: '/* 中文 */ .card{--color: red;color:var(--color);color:blue;background:url(https://example.invalid/trap)}',
  python: '# 中文注释\nimport os\nclass Box[T]:\n def get(self,x:T)->T:\n  return x\nos.system("touch /tmp/quickfile-user-code-must-not-run")\n',
  go: 'package sample\nimport ("strings";"fmt")\n// 中文注释\nfunc Identity[T any](value T)T{return value}\nfunc main(){fmt.Println(strings.TrimSpace(" 中文 "))}\n',
  html: '<!doctype html><html><head><style> .card{color:red} </style><script>globalThis.__user_code_ran__=true</script></head><body><div   z=" a  b " a="中文" >Hello <b>😀</b> !</div><pre> x\n  y </pre><textarea> keep\n  me </textarea></body></html>',
};

/** ~100 KiB / ~1,000 lines, syntax-valid and deterministic, with no external data. */
export function benchmarkSample(language: FormatLanguage): string {
  const encoder = new TextEncoder();
  const rows = (template: (i: number, text: string) => string) => Array.from({ length: 1000 }, (_, i) => {
    const prefix = '中文😀 ';
    return template(i, prefix + 'a'.repeat(Math.max(0, 100 - encoder.encode(template(i, prefix)).length)));
  });
  let source: string;
  switch (language) {
    case 'json': source = `[\n${rows((i, text) => `{"id":${i},"text":"${text}"}`).join(',\n')}\n]`; break;
    case 'xml': source = `<root>\n${rows((i, text) => `<row id="${i}">${text}</row>`).join('\n')}\n</root>`; break;
    case 'html': source = `<!doctype html><html><head><title>bench</title></head><body>\n${rows((i, text) => `<div   id="a${i}" >${text}</div>`).join('\n')}\n</body></html>`; break;
    case 'python': source = rows((i, text) => `x_${i}={"text":"${text}","id":${i}}`).join('\n'); break;
    case 'go': source = `package sample\nvar rows = []string{\n${rows((_i, text) => `"${text}",`).join('\n')}\n}\n`; break;
    case 'css': source = rows((i, text) => `.a${i}{--text:"${text}";color:red}`).join('\n'); break;
    case 'jsx': case 'tsx': source = rows((i, text) => `const x${i}=<div title="${text}">${i}</div>;`).join('\n'); break;
    default: source = rows((i, text) => `const x${i}={text:"${text}",id:${i}};`).join('\n');
  }
  return source + ' '.repeat(100 * 1024 - encoder.encode(source).length);
}
