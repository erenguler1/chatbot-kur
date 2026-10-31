#!/usr/bin/env bash
# Deploy planı: canlı Edge Function kaynağını indirir, yereldekiyle birebir karşılaştırır.
# Kullanım: plan.sh [fn ...]
#   İsim verilmezse: tüm fonksiyonlar (rag-eval ve *-test yalnızca adıyla).
# Canlı kaynak geri dönüş yedeği olarak saklanır: supabase/.temp/deploy-backups/<fn>-v<sürüm>/
# Salt okur (git, functions list, functions download). Hiçbir şey deploy etmez.
set -u
REF=ddsaqzfjcisakwfambmv
root=$(git rev-parse --show-toplevel) || exit 1
fdir="$root/supabase/functions"
bdir="$root/supabase/.temp/deploy-backups"
cd "$root" || exit 1
command -v jq >/dev/null || { echo "jq yok" >&2; exit 1; }

remote=$(supabase functions list --project-ref "$REF" -o json 2>/dev/null) || { echo "supabase functions list başarısız (login/ağ?)" >&2; exit 1; }

# Fonksiyonun yerel kaynakları: kendi klasörü + geçişli _shared import'ları (test dosyaları hariç)
deps() {
  local fn="$1" queue files f m
  files=$(ls "$fdir/$fn"/*.ts 2>/dev/null | grep -v '_test\.ts$')
  queue="$files"
  while [ -n "$queue" ]; do
    f=$(printf '%s\n' "$queue" | head -1); queue=$(printf '%s\n' "$queue" | sed 1d)
    [ -z "$f" ] && continue
    for m in $(grep -oE "from ['\"](\.\./_shared/|\./)[A-Za-z0-9_-]+\.ts['\"]" "$f" | grep -oE '[A-Za-z0-9_-]+\.ts'); do
      m="$fdir/_shared/$m"
      printf '%s\n' "$files" | grep -qxF "$m" && continue
      files=$(printf '%s\n%s' "$files" "$m"); queue=$(printf '%s\n%s' "$queue" "$m")
    done
  done
  printf '%s\n' "$files" | sed "s#^$fdir/##" | sort -u
}

if [ $# -gt 0 ]; then targets="$*"
else targets=$(cd "$fdir" && ls -d */ | tr -d / | grep -vxE '_shared|node_modules|rag-eval|.*-test'); fi

echo "HEAD: $(git rev-parse --short HEAD)  ($(git log -1 --format=%s))"
echo
for fn in $targets; do
  [ -d "$fdir/$fn" ] || { echo "## $fn: yerelde klasör yok, atlandı"; echo; continue; }
  case "$fn" in public-*) want=false; flag=" --no-verify-jwt" ;; *) want=true; flag="" ;; esac
  files=$(deps "$fn")
  dirty=$(cd "$fdir" && git status --porcelain -- $files)
  r=$(printf '%s' "$remote" | jq -c --arg n "$fn" '.[] | select(.slug==$n)')

  if [ -z "$r" ]; then
    echo "## $fn: YENİ (hiç deploy edilmemiş)"
    status="yeni"; backup="-"
  else
    ver=$(printf '%s' "$r" | jq -r .version); vj=$(printf '%s' "$r" | jq -r .verify_jwt)
    when=$(date -r $(( $(printf '%s' "$r" | jq -r .updated_at) / 1000 )) '+%Y-%m-%d %H:%M')
    backup="$bdir/$fn-v$ver"
    if [ ! -d "$backup/supabase/functions" ]; then
      rm -rf "$backup"; mkdir -p "$backup/supabase"
      supabase functions download "$fn" --project-ref "$REF" --workdir "$backup" >/dev/null 2>&1 \
        || { echo "## $fn: canlı kaynak indirilemedi; karşılaştırma yok"; echo; continue; }
      rm -rf "$backup/supabase/.temp"
    fi
    live="$backup/supabase/functions"
    changed=""
    for f in $files; do
      if [ ! -f "$live/$f" ]; then changed+="  + $f (canlıda yok)"$'\n'
      elif ! cmp -s "$live/$f" "$fdir/$f"; then
        changed+="  ~ $f ($(diff "$live/$f" "$fdir/$f" | grep -c '^[<>]') satır)"$'\n'
      fi
    done
    for f in $(cd "$live" && find . -name '*.ts' | sed 's#^\./##'); do
      printf '%s\n' "$files" | grep -qxF "$f" || changed+="  - $f (artık kullanılmıyor)"$'\n'
    done
    if [ -z "$changed" ]; then echo "## $fn: AYNI — canlı v$ver ($when) yereldekiyle birebir"; status="ayni"
    else echo "## $fn: FARKLI — canlı v$ver ($when)"; printf '%s' "$changed"; status="farkli"; fi
    [ "$vj" != "$want" ] && echo "  ⚠️ canlıda verify_jwt=$vj, beklenen $want"
  fi
  [ -n "$dirty" ] && { echo "  ⚠️ COMMIT EDİLMEMİŞ (deploy commit'siz kodu canlıya alır):"; printf '%s\n' "$dirty" | sed 's/^/    /'; }
  if [ "$status" != "ayni" ] || [ $# -gt 0 ]; then
    echo "  komut: supabase functions deploy $fn$flag"
    [ "$backup" != "-" ] && echo "  geri dönüş: cd $backup && supabase functions deploy $fn$flag --project-ref $REF"
  fi
  echo
done
