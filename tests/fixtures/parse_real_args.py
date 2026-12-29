# Feeds our generated command line to the REAL engine/infer.py argparse definition.
# Heavy imports (torch, corridorkey.*) are stubbed; the parser itself is untouched.
import argparse, json, os, sys
from unittest.mock import MagicMock
engine = sys.argv[1]
for name in ("torch", "corridorkey", "corridorkey.runtime", "corridorkey.video_io"):
    sys.modules[name] = MagicMock()
sys.path.insert(0, engine)
orig = argparse.ArgumentParser.parse_args
def capture(self, args=None, namespace=None):
    ns = orig(self, args, namespace)
    print(json.dumps(vars(ns), default=str))
    sys.exit(0)
argparse.ArgumentParser.parse_args = capture
sys.argv = ["infer.py"] + sys.argv[2:]
import infer
infer.main()
