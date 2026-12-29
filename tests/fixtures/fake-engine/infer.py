# Test double for CorridorKey's infer.py: same CLI, writes real (tiny) videos via ffmpeg.
# alpha  = white rectangle (x80..240, y40..140) with a small black hole (x150..170, y80..100)
# fg/checker = copy of the input; cutout = input colour + that matte as alpha.
import argparse, glob, json, os, subprocess, sys, time
ap = argparse.ArgumentParser()
ap.add_argument("--input"); ap.add_argument("--output_dir"); ap.add_argument("--temp_dir")
ap.add_argument("--outputs", nargs="*", default=["alpha", "fg"])
ap.add_argument("--despill_strength", type=float, default=0.5)
ap.add_argument("--ffmpeg_bin", default="ffmpeg")
ap.add_argument("--frame_dir_fps", type=float, default=24.0)
args, _ = ap.parse_known_args()
ff = args.ffmpeg_bin
os.makedirs(args.output_dir, exist_ok=True)
with open(os.path.join(args.output_dir, "args.json"), "w") as f:
    json.dump(sys.argv[1:], f)

is_dir = os.path.isdir(args.input)
name = os.path.basename(args.input.rstrip("/\\")) if is_dir else os.path.splitext(os.path.basename(args.input))[0]
if "oom" in name:
    print("torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB", file=sys.stderr)
    sys.exit(1)

if is_dir:
    frames = sorted(glob.glob(os.path.join(args.input, "frame_*")))
    ext = os.path.splitext(frames[0])[1]
    src = ["-framerate", str(args.frame_dir_fps), "-i", os.path.join(args.input, "frame_%06d" + ext)]
else:
    src = ["-i", args.input]

# what colour does the "engine" actually see? (blue-screen tests rely on this)
px = subprocess.run([ff, "-v", "error", *src, "-frames:v", "1", "-vf", "scale=320:180,crop=1:1:160:20", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                    capture_output=True).stdout
with open(os.path.join(args.output_dir, "input_pixel.json"), "w") as f:
    json.dump(list(px[:3]), f)
if is_dir:
    n_frames = len(frames)
else:
    pr = subprocess.run([ff.replace("ffmpeg", "ffprobe"), "-v", "error", "-count_packets", "-select_streams", "v:0",
                         "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", args.input], capture_output=True, text=True)
    n_frames = int(pr.stdout.strip() or 0)
with open(os.path.join(args.output_dir, "input_info.json"), "w") as f:
    json.dump({"frames": n_frames, "pixel": list(px[:3])}, f)

print("Loading CorridorKey v2 runtime weights: fake", flush=True)
print("    frozen VFM prepass: T=50, grid=4x4, chunk=8", flush=True)
slow = "slow" in name
for i in range(1, 6):
    print(f"      window {i}/5 [0:{i*10}]", flush=True)
    time.sleep(30 if slow else 0.05)

MATTE = ("color=black:s=320x180:r=25:d=1,drawbox=x=80:y=40:w=160:h=100:color=white:t=fill,"
         "drawbox=x=150:y=80:w=20:h=20:color=black:t=fill")
suffix = {"alpha": "alpha.mp4", "fg": "fg.mp4", "cutout": "cutout.mov",
          "checker": f"checker_comp_despill{int(args.despill_strength*100):03d}.mp4"}
for o in args.outputs:
    out = os.path.join(args.output_dir, f"{name}_{suffix[o]}")
    if o == "alpha":
        cmd = [ff, "-y", "-v", "error", "-f", "lavfi", "-i", MATTE + ",format=yuv444p10le", "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv444p10le", out]
    elif o == "cutout":
        cmd = [ff, "-y", "-v", "error", *src, "-f", "lavfi", "-i", MATTE, "-filter_complex",
               "[0:v]scale=320:180,fps=25,format=yuva444p10le[c];[1:v]format=gray10le[a];[c][a]alphamerge", "-t", "1", "-an",
               "-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le", out]
    else:
        cmd = [ff, "-y", "-v", "error", *src, "-t", "1", "-an", "-vf", "scale=320:180,fps=25", "-c:v", "libx264", "-pix_fmt", "yuv420p", out]
    subprocess.run(cmd, check=True)
print(f"  wrote {len(args.outputs)} output video(s) for {name} (50 frames @ 320x180)")
