#!/usr/bin/env bash
# Growth Engine self-update (run by the dashboard "Update" button, or by hand as root).
set -euo pipefail
echo "== $(date) update start"
cd /opt/campaign-app && git pull --ff-only
cp -r growth-engine/src growth-engine/public growth-engine/deploy growth-engine/package.json /opt/growth-engine/
cd /opt/growth-engine
if ! cmp -s package.json .pkg.installed; then npm install --omit=dev --silent && cp package.json .pkg.installed; fi
git -C /opt/campaign-app log --oneline -1
echo "== restarting"
pm2 restart growth-engine --update-env >/dev/null
echo "UPDATE_DONE"
