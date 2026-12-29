"""Hold a model's weights on the GPU until stdin closes (Load / Unload button)."""
import pathlib, sys
import torch
from safetensors.torch import load_file

try:
    held, root = [], pathlib.Path(sys.argv[1])
    files = [root] if root.is_file() else sorted(root.rglob("*"))
    for f in files:
        if f.suffix == ".safetensors":
            held.append(load_file(str(f), device="cuda"))
        elif f.suffix in (".pt", ".pth"):
            held.append(torch.load(f, map_location="cuda", weights_only=True))
    if not held:
        raise RuntimeError("no loadable weights found; download the model first")
    print(f"READY {torch.cuda.memory_allocated()}", flush=True)
    sys.stdin.read()
except Exception as e:
    print(f"ERROR {e}", flush=True)
