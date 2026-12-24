set -e
bars=$(for i in 0 1 2 3 4 5 6 7 8 9; do printf ",drawbox=x=%d:y=0:w=128:h=100:color=white:t=fill:enable='mod(floor(n/%d),2)'" $((i*128)) $((1<<i)); done)
make() { ffmpeg -y -v error -f lavfi -i "testsrc2=size=1280x720:rate=30:duration=20" -vf "$2drawbox=x=0:y=0:w=1280:h=100:color=black:t=fill$bars" -c:v libx264 -pix_fmt yuv420p -preset fast $3 -movflags +faststart "$1"; }
make film.mp4 "" "-crf 38"
make film-4m.mp4 "noise=alls=25:allf=t," "-b:v 3700k -maxrate 4000k -bufsize 4000k"
ffmpeg -y -v error -f lavfi -i testsrc=size=640x360:rate=25:duration=10 -pix_fmt yuv420p -an -c:v libvpx-vp9 -auto-alt-ref 0 -g 250 -b:v 4M clip.webm
