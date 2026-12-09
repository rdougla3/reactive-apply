#!/usr/bin/env bash
set -euo pipefail
# Use the same Python minor version as the daemon image. Nothing installs into the shared runtime.
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
python_bin="${APPLICANT_JOBSPY_PYTHON:-python3.13}"
"$python_bin" -m venv "$script_dir/.venv-jobspy"
"$script_dir/.venv-jobspy/bin/python" -m pip install 'python-jobspy>=1.1.80,<2.0'
minor="$("$python_bin" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
printf 'Set APPLICANT_JOBSPY_PYTHONPATH=/opt/applicant-daemon/.venv-jobspy/lib/python%s/site-packages in server-stack environment, then recreate applicant-daemon.\n' "$minor"
