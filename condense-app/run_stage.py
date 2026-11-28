"""
Exec-mode stage launcher for Condense.
Avoids POSIX shell (`sh -c`), which strips hyphenated env var names like KAFKA-PASSWORD.
"""

import os
import runpy
import sys

STAGE_FILES = {
    "main": "main.py",
    "stage1_source": "stage1_source.py",
    "stage2_refiner": "stage2_refiner.py",
    "stage3_incidents": "stage3_incidents.py",
    "stage4_advisor": "stage4_advisor.py",
}

stage = (os.getenv("APP_STAGE") or "main").strip()
target = STAGE_FILES.get(stage, "main.py")
script_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), target)
sys.argv = [script_path]
runpy.run_path(script_path, run_name="__main__")
