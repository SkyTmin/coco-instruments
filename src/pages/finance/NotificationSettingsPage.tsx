import { useState } from 'react';
import { useRawInitData } from '@tma.js/sdk-react';
import { LEAD_OPTIONS, LeadPicker, Screen } from '@/components/ui';
import { useFinanceStore } from '@/store';
import { peopleReminderPrefs, testReminder } from '@/lib/reminders';

const PEOPLE_LEADS = [...LEAD_OPTIONS, { v: 14, label: 'за 2 недели' }];
import { tapLight } from '@/lib/haptics';

export function NotificationSettingsPage() {
  const prefs = useFinanceStore((s) => s.reminderPrefs);
  const setPrefs = useFinanceStore((s) => s.setReminderPrefs);
  const rawInitData = useRawInitData();
  const [testMsg, setTestMsg] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  const people = peopleReminderPrefs(prefs);
  const anyOn = prefs.enabled || people.enabled;
  const time = `${String(prefs.hour).padStart(2, '0')}:${String(prefs.minute).padStart(2, '0')}`;

  const runTest = async () => {
    setTesting(true);
    setTestMsg(null);
    const r = await testReminder(rawInitData);
    setTesting(false);
    setTestMsg(
      r.ok
        ? r.queued
          ? r.dispatched
            ? '✅ Отправляю — придёт в течение ~1 минуты'
            : '✅ В очереди — придёт автоматически в течение нескольких минут'
          : '✅ Отправили — проверьте чат с ботом'
        : `Не удалось — ${r.error || 'проверьте внутри Telegram'}`,
    );
  };

  return (
    <Screen title="Напоминания" subtitle="Платежи и люди">
      <label className="toggle-row">
        <span>Напоминать о платежах</span>
        <input
          type="checkbox"
          checked={prefs.enabled}
          onChange={(e) => setPrefs({ enabled: e.target.checked })}
        />
      </label>

      {prefs.enabled && (
        <div className="field">
          <label className="field__label">Когда напоминать (по умолчанию)</label>
          <LeadPicker value={prefs.leads} onChange={(leads) => setPrefs({ leads })} />
        </div>
      )}

      <label className="toggle-row" style={{ marginTop: 14 }}>
        <span>Напоминать о людях: дни рождения и обещания</span>
        <input
          type="checkbox"
          checked={people.enabled}
          onChange={(e) => setPrefs({ people: { ...people, enabled: e.target.checked } })}
        />
      </label>

      {people.enabled && (
        <div className="field">
          <label className="field__label">О дне рождения — за сколько дней</label>
          <LeadPicker
            value={people.leads}
            options={PEOPLE_LEADS}
            onChange={(leads) => setPrefs({ people: { ...people, leads } })}
          />
          <p className="muted" style={{ fontSize: 13, margin: '6px 0 0' }}>
            Обещания — в день «напомнить», а если его нет — в день срока.
          </p>
        </div>
      )}

      {anyOn && (
        <>
          <div className="field">
            <label className="field__label">Во сколько (МСК)</label>
            <input
              className="input"
              type="time"
              value={time}
              onChange={(e) => {
                const [h, m] = e.target.value.split(':').map(Number);
                setPrefs({ hour: h || 0, minute: m || 0 });
              }}
            />
          </div>

          <button
            className="btn btn--block"
            disabled={testing}
            onClick={() => {
              tapLight();
              void runTest();
            }}
          >
            {testing ? 'Отправляем…' : 'Прислать тестовое уведомление'}
          </button>
          {testMsg && (
            <p className="muted" style={{ marginTop: 10, fontSize: 14 }}>
              {testMsg}
            </p>
          )}
        </>
      )}

      <div className="card" style={{ marginTop: 18 }}>
        <p className="muted" style={{ fontSize: 13, margin: 0, lineHeight: 1.5 }}>
          Уведомления приходят сообщением от <b>@coco_instruments_bot</b> в выбранное время (МСК).
          Можно выбрать несколько вариантов — например, «за день» и «в день» сразу. Для отдельного
          платежа дни и время настраиваются прямо в его форме. Время одно на всё — и для платежей, и
          для людей. <b>Важно:</b> чтобы бот мог писать, откройте @coco_instruments_bot и нажмите
          «Запустить».
        </p>
      </div>
    </Screen>
  );
}
