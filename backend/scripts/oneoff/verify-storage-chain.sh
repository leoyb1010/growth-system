#!/bin/bash
# One-shot real scheduler verification; leaves existing schedules unchanged.
set -euo pipefail
BACKEND_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
RUN_DIR="${1:?verification directory required}"
case "${RUN_DIR}" in "${BACKEND_DIR}"/backups/chain-verify-*) ;; *) exit 2 ;; esac
mkdir -p "${RUN_DIR}"
mkdir "${RUN_DIR}/running" 2>/dev/null || exit 0
exec >> "${RUN_DIR}/result.log" 2>&1
finish() { local result=$?; echo "${result}" > "${RUN_DIR}/exit-code"; }
trap finish EXIT
export BACKUP_NOTIFY=0
unset BACKUP_SKIP_PRUNE BACKUP_SUPERVISED
/bin/bash "${BACKEND_DIR}/backup.sh" daily
cd "${BACKEND_DIR}/.."
/usr/bin/python3 "${BACKEND_DIR}/scripts/run-with-timeout.py" 40 "${HOME}/.local/bin/node" -e '
  require("./backend/node_modules/dotenv").config({path:"./backend/.env"});
  require("./backend/src/services/backupWorkerService").runOffsiteBackup()
    .then(result=>console.log("OFFSITE_VERIFIED="+result))
    .catch(error=>{console.error(error.message);process.exitCode=1});
'
