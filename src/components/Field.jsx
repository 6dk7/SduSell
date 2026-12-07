import { cloneElement, useId } from 'react';
import { useLocale } from '../i18n/index.jsx';

// Label + input + optional hint. The label is wired to the input automatically.
export function Field({ label, hint, children }) {
  const id = useId();
  const { t } = useLocale();
  return (
    <div className="field">
      <label htmlFor={id}>{t(label)}</label>
      {cloneElement(children, { id })}
      {hint ? <p className="hint">{t(hint)}</p> : null}
    </div>
  );
}

export function CitySelect({ cities, blankLabel = 'Choose a city', withBlank = true, ...props }) {
  const { t } = useLocale();
  return (
    <select name="city" {...props}>
      {withBlank ? <option value="">{t(blankLabel)}</option> : null}
      {cities.map((c) => <option key={c} value={c}>{t(c)}</option>)}
    </select>
  );
}
