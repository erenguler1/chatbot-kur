import { DAY_NAMES, MAX_HOURS_NOTE_CHARS, type HoursDraft } from '../lib/businessHours'

const TIME_CLASS =
  'h-9 bg-[var(--bg-app)] border border-[var(--border)] rounded-[var(--radius-input)] px-2 text-sm text-[var(--text)] focus:outline-none focus:border-[var(--accent)] disabled:opacity-40 transition-colors'

interface Props {
  value: HoursDraft
  onChange: (next: HoursDraft) => void
  error: string
}

export function BusinessHoursField({ value, onChange, error }: Props) {
  const setDay = (i: number, patch: Partial<HoursDraft['days'][number]>) =>
    onChange({ ...value, days: value.days.map((d, k) => (k === i ? { ...d, ...patch } : d)) })

  return (
    <fieldset>
      <legend className="block text-sm font-medium text-[var(--text)] mb-1.5">Çalışma Saatleri</legend>
      <p className="text-xs text-[var(--text-muted)] -mt-1 mb-3">
        Bot "şu an açık mısınız", "yarın 9'da gelebilir miyim" gibi soruları bu saatlere ve Türkiye saatine göre
        cevaplar. Hiç gün işaretlemezsen belgelere ve soru-cevaplara bakar; orada da yoksa bilmediğini söyler.
        Kapanış açılıştan önceyse (ör. 18:00–02:00) ertesi gün kapanır.
      </p>
      <div className="flex flex-col gap-2">
        {DAY_NAMES.map((name, i) => {
          const day = value.days[i]
          return (
            <div key={name} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <label className="flex items-center gap-2 w-32 cursor-pointer text-sm text-[var(--text)]">
                <input
                  type="checkbox"
                  checked={day.open}
                  onChange={(e) => setDay(i, { open: e.target.checked })}
                  className="w-4 h-4 accent-[var(--accent)] cursor-pointer"
                />
                {name}
              </label>
              {day.open ? (
                <div className="flex items-center gap-2">
                  <input
                    type="time"
                    aria-label={`${name} açılış`}
                    value={day.from}
                    onChange={(e) => setDay(i, { from: e.target.value })}
                    className={TIME_CLASS}
                  />
                  <span className="text-[var(--text-dim)] text-sm">–</span>
                  <input
                    type="time"
                    aria-label={`${name} kapanış`}
                    value={day.to}
                    onChange={(e) => setDay(i, { to: e.target.value })}
                    className={TIME_CLASS}
                  />
                </div>
              ) : (
                <span className="text-xs text-[var(--text-dim)]">Kapalı</span>
              )}
            </div>
          )
        })}
      </div>
      <label htmlFor="hoursNote" className="block text-xs text-[var(--text-muted)] mt-3 mb-1">
        Tatil / özel gün notu (isteğe bağlı)
      </label>
      <textarea
        id="hoursNote"
        maxLength={MAX_HOURS_NOTE_CHARS}
        placeholder="Ör. 1 Ocak'ta kapalıyız; bayramın 2. günü 12:00'de açılıyoruz."
        value={value.note}
        onChange={(e) => onChange({ ...value, note: e.target.value })}
        className="w-full h-16 bg-[var(--bg-app)] border border-[var(--border)] rounded-[var(--radius-input)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--text-dim)] focus:outline-none focus:border-[var(--accent)] resize-none transition-colors"
      />
      {error && <div className="text-xs text-[var(--danger)] mt-1">{error}</div>}
    </fieldset>
  )
}
