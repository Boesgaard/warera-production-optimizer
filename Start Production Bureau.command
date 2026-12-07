#!/bin/zsh
cd -- "$(dirname -- "$0")" || exit 1
printf "Open http://127.0.0.1:8777/ after the server starts.\n"
npm run dev -- --host 127.0.0.1 --port 8777 --strictPort
