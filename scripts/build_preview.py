"""Package a read-only snapshot with an isolated, local-only execution notebook."""
import argparse
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read(path):
    return (ROOT / path).read_text(encoding='utf-8')


def build(snapshot=ROOT / 'data/latest.json'):
    data = json.dumps(json.loads(snapshot.read_text(encoding='utf-8')), ensure_ascii=False).replace('<', r'\u003c')
    model = read('ui/model.js').replace('export ', '')
    ui = read('ui/dashboard.js').split('\n', 1)[1]
    script = f'window.assetMonitorPreview={data};\n{model}\n{ui}'
    html = read('index.html').replace('<link rel="stylesheet" href="./ui/dashboard.css?v=3">',
                                      '<style>\n' + read('ui/dashboard.css') + '</style>')
    return html.replace('<script type="module" src="./ui/dashboard.js?v=3"></script>',
                        '<script>\n' + script + '\n</script>')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='生成独立的离线预览（内含仓库快照）')
    parser.add_argument('destination', type=Path)
    parser.add_argument('--snapshot', type=Path, default=ROOT / 'data/latest.json',
                        help='指定快照文件，默认读取 data/latest.json')
    args = parser.parse_args()
    if args.destination.resolve() == ROOT / 'index.html':
        parser.error('请选择独立的文件名，以免覆盖线上页面')
    args.destination.write_text(build(args.snapshot), encoding='utf-8')
