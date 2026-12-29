"""Offline comparison of projected depth grids. Run from AI_Hub with Python + psutil."""
import csv, hashlib, json, subprocess, time
from pathlib import Path
import psutil

root = Path('../SpaceSift').resolve()
def rows(name):
    with (root / 'eval' / (name + '.csv')).open(encoding='utf-8-sig') as f:
        return list(csv.DictReader(f))

def request(method, params, i):
    msg = dict(jsonrpc='2.0', method=method, params=params)
    if i:
        msg['id'] = i
    proc.stdin.write(json.dumps(msg) + '\n')
    proc.stdin.flush()
    if i:
        reply = json.loads(proc.stdout.readline())
        if 'result' not in reply or reply['result'].get('isError'):
            raise ValueError(str(reply)[:300])
        return reply['result'].get('structuredContent')

def score(grid, n, points, pairs):
    def value(key):
        x, y = points[key]
        return grid[int(y*n)][int(x*n)]
    counts = [0]*4  # correct, wrong, skipped, calls on ambiguous pairs
    for pair in pairs:
        a, b = value(pair['a']), value(pair['b'])
        known = None not in (a,b) and abs(a-b) > 4.5
        if pair['closer'] == 'unknown':
            counts[3] += int(known)
        elif not known:
            counts[2] += 1
        else:
            counts[int(('a' if a>b else 'b') != pair['closer'])] += 1
    return counts

annotations = {r['id']:r for r in rows('annotations')}
pairs = rows('pairs')
for row in rows('manifest'):
    key = row['id']
    if row['split'] != 'test' or key in ('15597','197339','203842'):
        continue
    image = root / f'eval/images/{key}.jpg'
    assert hashlib.sha256(image.read_bytes()).hexdigest() == row['sha256'].lower()
    start = time.perf_counter()
    with subprocess.Popen([root/'target/release/spacesift.exe','serve','--model',root/'models/model.onnx','--image','photo',image],
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as proc:
        try:
            request('initialize',dict(protocolVersion='2024-11-05',capabilities={},clientInfo=dict(name='grid',version='1')),1)
            request('notifications/initialized',{},None)
            data = request('tools/call',dict(name='analyze_image',arguments=dict(image_id='photo')),2)
            base = data['near_pct_grid']
            mid = time.perf_counter()
            fine = [[None]*8 for _ in range(8)]
            for i in range(64):
                y,x = divmod(i,8)
                args = dict(analysis_id=data['analysis_id'],box=[x/8,y/8,(x+1)/8,(y+1)/8])
                cell = request('tools/call',dict(name='inspect_region',arguments=args),3+i)
                if cell['iqr'] is not None and cell['iqr'] <= .12:
                    fine[y][x] = int(cell['median']*100+.5)
            end = time.perf_counter()
            peak = psutil.Process(proc.pid).memory_info().peak_wset
        finally:
            proc.terminate()
    ann = annotations[key]
    points = {k:(int(ann[k+'_x'])/data['width'],int(ann[k+'_y'])/data['height']) for k in ['r'+str(j) for j in range(1,9)]}
    subset = [p for p in pairs if p['id']==key]
    print(key,*score(base,4,points,subset),*score(fine,8,points,subset),round(1000*(mid-start)),round(1000*(end-mid)),peak,flush=True)
