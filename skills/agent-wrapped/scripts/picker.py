"""Build a local film picker. The manifest contains only public titles and MP4 names."""
import base64,sys,json,re,subprocess
from pathlib import Path
def make(manifest,out):
    data=json.loads(Path(manifest).read_text())
    items=[]
    for m in data['films']:
        name=m['file']
        if not re.fullmatch(r'[a-zA-Z0-9 _.-]+\.mp4',name): raise ValueError('Use an MP4 basename, without folders')
        film=out/name
        seconds=float(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',str(film)]))
        jpg=subprocess.check_output(['ffmpeg','-v','error','-ss','2.25','-i',str(film),'-frames:v','1','-vf','scale=720:-2','-q:v','2','-c:v','mjpeg','-f','image2pipe','-'])
        poster='data:image/jpeg;base64,'+base64.b64encode(jpg).decode('ascii')
        items.append(dict(name=m['name'],note=m['note'],detail=m['detail'],file=name,poster=poster,seconds=round(seconds),chapters=m.get('chapters',{})))
    if not items:raise ValueError('Supply at least one film')
    template=Path(__file__).with_name('picker.html').read_text()
    doc=json.dumps(dict(title=data['title'],films=items),ensure_ascii=False).replace('<','\\u003c')
    (out/'Watch Wrapped.html').write_text(template.replace('/*FILMS*/',doc))
if __name__=='__main__':make(sys.argv[1],Path(sys.argv[2]))
