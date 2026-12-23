import { useState } from 'preact/hooks';
import type { ApiResult } from './types';

export type Confirm = { title: string; text: string; steps: number; run: () => Promise<ApiResult<unknown>> };

export function ConfirmBox({ c, onClose }: { c: Confirm; onClose: (r?: ApiResult<unknown>) => void }) {
  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState(false);
  return (
    <div class="modal">
      <div class="dialog" role="dialog" aria-modal="true">
        <h2>{c.title}</h2>
        <p>{step === 1 ? c.text : 'Это необратимо. Подтвердите ещё раз.'}</p>
        <div class="actions">
          <button onClick={() => onClose()} disabled={busy}>Отмена</button>
          <button class="danger" disabled={busy} onClick={async () => {
            if (step < c.steps) { setStep(step + 1); return; }
            setBusy(true);
            onClose(await c.run());
          }}>{step < c.steps ? 'Да, продолжить' : 'Выполнить'}</button>
        </div>
      </div>
    </div>
  );
}
