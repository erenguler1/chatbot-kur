#!/usr/bin/env bash
# PreToolUse (Bash): "supabase functions deploy" komutlarında JWT bayrağını denetler.
#   public-*  → --no-verify-jwt ZORUNLU (anonim widget çağırır)
#   whatsapp-webhook → --no-verify-jwt ZORUNLU (Meta JWT göndermez; tek koruma imza)
#   diğerleri → --no-verify-jwt YASAK (embed-document admin kontrolü JWT'ye dayanır)
#   isim yok  → engellenir (config.toml yok; hepsi verify_jwt=true ile gider, widget bozulur)
# Çıkış 2 = komut engellenir, stderr modele gider.
set -u
# Fail-closed: jq yoksa komutu denetleyemeyiz → engelle.
command -v jq >/dev/null 2>&1 || { echo "deploy-guard: jq bulunamadı; deploy denetlenemiyor, engellendi. jq'yu kur (brew install jq)." >&2; exit 2; }
cmd=$(jq -r '.tool_input.command // empty')
[ -z "$cmd" ] && exit 0
case "$cmd" in *"functions deploy"*) ;; *) exit 0 ;; esac

errors=""
# Komutu && || ; | ve satır sonlarından parçala, her parçayı ayrı denetle.
while IFS= read -r seg; do
  # "supabase functions deploy" sonrası
  rest=$(printf '%s' "$seg" | sed -nE 's/.*supabase[[:space:]]+functions[[:space:]]+deploy([[:space:]]|$)(.*)/\2/p')
  printf '%s' "$seg" | grep -qE 'supabase[[:space:]]+functions[[:space:]]+deploy([[:space:]]|$)' || continue

  names=(); nojwt=0; skip=0
  for tok in $rest; do
    if [ $skip -eq 1 ]; then skip=0; continue; fi
    case "$tok" in
      --no-verify-jwt) nojwt=1 ;;
      --project-ref|--import-map|--workdir|--env-file|--prune) [ "$tok" = "--prune" ] || skip=1 ;;
      -*) ;;
      *) names+=("$tok") ;;
    esac
  done

  if [ ${#names[@]} -eq 0 ]; then
    errors+="- Fonksiyon adı yok: 'supabase functions deploy' tek tek isimle çalıştırılmalı (public-* --no-verify-jwt ile, diğerleri onsuz).\n"
    continue
  fi
  pub=(); priv=()
  for n in "${names[@]}"; do
    case "$n" in public-*|whatsapp-webhook) pub+=("$n") ;; *) priv+=("$n") ;; esac
  done
  if [ ${#pub[@]} -gt 0 ] && [ ${#priv[@]} -gt 0 ]; then
    errors+="- Aynı komutta public (${pub[*]}) ve JWT'li (${priv[*]}) fonksiyonlar var; bayrak ikisine birden uyamaz. Ayrı komutlarla deploy et.\n"
  elif [ ${#pub[@]} -gt 0 ] && [ $nojwt -eq 0 ]; then
    errors+="- ${pub[*]}: --no-verify-jwt eksik. Anonim widget 401 alır.\n"
  elif [ ${#priv[@]} -gt 0 ] && [ $nojwt -eq 1 ]; then
    errors+="- ${priv[*]}: --no-verify-jwt OLMAMALI. JWT doğrulaması kapanır (embed-document'ta admin kontrolü güvensiz olur).\n"
  fi
done < <(printf '%s\n' "$cmd" | sed -E 's/(\&\&|\|\||;|\|)/\n/g')

if [ -n "$errors" ]; then
  printf 'Deploy engellendi (AGENTS.md → Edge Functions → Deploy komutları):\n%b' "$errors" >&2
  exit 2
fi
exit 0
