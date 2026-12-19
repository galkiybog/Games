#!/bin/bash
# Поднимает версию Sketchback: номер в игре, кэш сервис-воркера и version.json (по нему телефоны узнают об обновлении).
set -e
cd "$(dirname "$0")/../public/sketchback"
N=$(( $(grep -o "APP_N=[0-9]*" index.html | cut -d= -f2) + 1 )); D=$(date +%d.%m.%Y)
sed -i -E "s/APP_N=[0-9]+,APP_VER='[^']*'/APP_N=$N,APP_VER='$N от $D'/" index.html
sed -i -E "s/const C = 'sketchback-v[0-9]+'/const C = 'sketchback-v$N'/" sw.js
echo "{\"n\":$N}" > version.json
echo "версия $N"
