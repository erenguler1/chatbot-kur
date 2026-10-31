#!/usr/bin/env bash
# PreToolUse (Edit|Write|NotebookEdit|Bash):
#   - git'te kayıtlı (uygulanmış) migration dosyalarını değiştirmeyi engeller → yeni migration yazılmalı
#   - .env / .env.* dosyalarını engeller (.example hariç)
# Bash'te yazma biçimleri: > / >> yönlendirme, tee, sed -i, perl -i, truncate, rm, mv, cp (hedef).
# Okumalar (cat, grep, supabase db query -f …) serbest.
# Çıkış 2 = araç çağrısı engellenir, stderr modele gider.
set -u
set -f # token'larda glob genişletme yok

# Fail-closed: jq yoksa girdiyi okuyamayız → engelle.
command -v jq >/dev/null 2>&1 || { echo "protect-files: jq bulunamadı; dosya koruması denetlenemiyor, engellendi. jq'yu kur (brew install jq)." >&2; exit 2; }

input=$(cat)
proj="${CLAUDE_PROJECT_DIR:-$(pwd)}"
tool=$(printf '%s' "$input" | jq -r '.tool_name // empty')

# Yol korumalı mı? Korumalıysa nedenini stdout'a yazar ve 0 döner.
protected() {
  local p="$1" rel base
  p="${p#\"}"; p="${p%\"}"; p="${p#\'}"; p="${p%\'}"
  [ -z "$p" ] && return 1
  rel="${p#"$proj"/}"; rel="${rel#./}"
  base=$(basename -- "$p")
  case "$base" in
    *.example) ;;
    .env|.env.*) echo "$base gizli anahtar içerir; Claude düzenlemez. Değişikliği kendin yap (gerekirse .env.local.example'ı güncelleyebilirim)."; return 0 ;;
  esac
  case "$rel" in
    supabase/migrations/*.sql)
      if git -C "$proj" ls-files --error-unmatch -- "$rel" >/dev/null 2>&1; then
        echo "$rel git'te kayıtlı (uygulanmış migration). AGENTS.md: uygulanmış migration dosyasını değiştirme; düzeltme için yeni supabase/migrations/NNN_ad.sql yaz."
        return 0
      fi ;;
  esac
  return 1
}

block() { echo "Engellendi: $1" >&2; exit 2; }

if [ "$tool" != "Bash" ]; then
  f=$(printf '%s' "$input" | jq -r '.tool_input.file_path // .tool_input.notebook_path // empty')
  [ -z "$f" ] && exit 0
  if why=$(protected "$f"); then block "$why"; fi
  exit 0
fi

cmd=$(printf '%s' "$input" | jq -r '.tool_input.command // empty')
[ -z "$cmd" ] && exit 0
# Hızlı çıkış: korumalı bir yol hiç geçmiyorsa denetleme.
printf '%s' "$cmd" | grep -qE '(supabase/migrations/[^[:space:]]*\.sql|\.env)' || exit 0

check() { local why; if why=$(protected "$1"); then block "$why (Bash ile yazma)"; fi; }

while IFS= read -r seg; do
  # 1) Yönlendirme hedefleri: >file, > file, >>file, 1> file (>&1 gibi fd kopyaları hariç)
  while IFS= read -r t; do
    [ -n "$t" ] && check "$(printf '%s' "$t" | sed -E 's/^[0-9]*>>?[[:space:]]*//')"
  done < <(printf '%s' "$seg" | grep -oE '[0-9]*>>?[[:space:]]*[^[:space:]&|;<>()]+' || true)

  # 2) Dosyayı yerinde değiştiren komutlar
  read -r -a toks <<<"$seg"
  [ ${#toks[@]} -eq 0 ] && continue
  # Baştaki "sudo", "env X=Y", "command" gibi önekleri atla
  i=0
  while [ $i -lt ${#toks[@]} ]; do
    case "${toks[$i]}" in sudo|command|env|*=*) i=$((i+1)) ;; *) break ;; esac
  done
  prog="${toks[$i]:-}"; prog="${prog##*/}"
  args=("${toks[@]:$((i+1))}")
  case "$prog" in
    sed|gsed|perl)
      if printf '%s ' "${args[@]}" | grep -qE '(^|[[:space:]])-[a-zA-Z]*i'; then
        for a in "${args[@]}"; do check "$a"; done
      fi ;;
    tee|truncate|rm|unlink|mv|shred)
      for a in "${args[@]}"; do case "$a" in -*) ;; *) check "$a" ;; esac; done ;;
    cp|install|rsync|ln)
      [ ${#args[@]} -gt 0 ] && check "${args[${#args[@]}-1]}" ;;
  esac
done < <(printf '%s\n' "$cmd" | sed -E 's/(\&\&|\|\||;|\|)/\n/g')

exit 0
