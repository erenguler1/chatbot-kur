#!/usr/bin/env bash
# Deploy sonrası doğrulama (model çağırmaz, veri yazmaz):
#   - functions list: sürüm, verify_jwt beklenen değerde mi
#   - CORS preflight 2xx ve Allow-Headers istemcinin gönderdiği başlıkları içermeli
#   - JWT'li fonksiyon: kimliksiz POST → 401 olmalı (verify_jwt gerçekten açık)
# Kullanım: verify.sh fn[:beklenenSürüm] ...   (örn. verify.sh chat:25 public-chat:21)
set -u
REF=ddsaqzfjcisakwfambmv
BASE="https://$REF.supabase.co/functions/v1"
remote=$(supabase functions list --project-ref "$REF" -o json 2>/dev/null) || { echo "functions list başarısız" >&2; exit 1; }
fail=0
for arg in "$@"; do
  fn="${arg%%:*}"; exp=""; [ "$arg" != "$fn" ] && exp="${arg#*:}"
  r=$(printf '%s' "$remote" | jq -c --arg n "$fn" '.[] | select(.slug==$n)')
  [ -z "$r" ] && { echo "✗ $fn: canlıda yok"; fail=1; continue; }
  ver=$(printf '%s' "$r" | jq -r .version); vj=$(printf '%s' "$r" | jq -r .verify_jwt); st=$(printf '%s' "$r" | jq -r .status)
  case "$fn" in public-*) want=false ;; *) want=true ;; esac
  line="$fn v$ver $st verify_jwt=$vj"
  ok=1
  [ "$st" = ACTIVE ] || ok=0
  [ "$vj" = "$want" ] || { ok=0; line+=" (beklenen $want)"; }
  [ -n "$exp" ] && [ "$ver" != "$exp" ] && { ok=0; line+=" (beklenen v$exp)"; }
  # Preflight: tarayıcının gerçekten gönderdiği başlıklar.
  #   public-* → widget fetch'i: content-type, apikey (usePublic*.ts)
  #   JWT'li   → supabase.functions.invoke: authorization, x-client-info, apikey, content-type
  if [ "$want" = true ]; then need="authorization x-client-info apikey content-type"; else need="content-type apikey"; fi
  hdrs=$(curl -s -D - -o /dev/null -X OPTIONS "$BASE/$fn" -H 'Origin: https://chatbot-kur.vercel.app' \
    -H 'Access-Control-Request-Method: POST' -H "Access-Control-Request-Headers: $(echo $need | tr ' ' ',')")
  code=$(printf '%s' "$hdrs" | head -1 | awk '{print $2}')
  allow=$(printf '%s' "$hdrs" | grep -i '^access-control-allow-headers:' | tr 'A-Z' 'a-z')
  line+=" | preflight=$code"
  case "$code" in 2??) ;; *) ok=0 ;; esac
  for h in $need; do printf '%s' "$allow" | grep -q "$h" || { ok=0; line+=" ($h yok)"; }; done
  if [ "$want" = true ]; then
    code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/$fn" -H 'Content-Type: application/json' -d '{}')
    line+=" | kimliksiz POST=$code"; [ "$code" = 401 ] || ok=0
  fi
  [ $ok = 1 ] && echo "✓ $line" || { echo "✗ $line"; fail=1; }
done
exit $fail
