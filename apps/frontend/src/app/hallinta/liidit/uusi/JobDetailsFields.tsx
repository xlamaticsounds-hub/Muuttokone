'use client';

import { APARTMENT_SIZES, JOB_SERVICE_TYPES, type JobDetailsForm } from '@/lib/job-details';
import { inputClass, labelClass, textareaClass } from '../../form-styles';

// Muualta tulleen keikan tiedot lomakkeella (tekoäly täyttää kuvakaappauksista, ihminen tarkistaa).
// Tallentuvat liidille samoihin kenttiin kuin laskurin keikoilla ja näkyvät partiolle (lib/job-details.ts).
export default function JobDetailsFields({
  value,
  onChange,
  idPrefix,
}: {
  value: JobDetailsForm;
  onChange: (patch: Partial<JobDetailsForm>) => void;
  idPrefix: string;
}) {
  const id = (name: string) => `${idPrefix}-${name}`;
  const elevatorSelect = (name: 'elevatorFrom' | 'elevatorTo', label: string) => (
    <div>
      <label htmlFor={id(name)} className={labelClass}>{label}</label>
      <select id={id(name)} value={value[name]} onChange={(e) => onChange({ [name]: e.target.value as JobDetailsForm[typeof name] })} className={inputClass}>
        <option value="">Ei tiedossa</option>
        <option value="true">Hissi</option>
        <option value="false">Ei hissiä</option>
      </select>
    </div>
  );
  const numberInput = (name: 'squareMeters' | 'volumeM3' | 'crewSize' | 'floorFrom' | 'floorTo', label: string, placeholder?: string) => (
    <div>
      <label htmlFor={id(name)} className={labelClass}>{label}</label>
      <input
        id={id(name)}
        inputMode="decimal"
        maxLength={6}
        value={value[name]}
        onChange={(e) => onChange({ [name]: e.target.value })}
        placeholder={placeholder}
        className={inputClass}
      />
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor={id('service')} className={labelClass}>Palvelu</label>
          <select id={id('service')} value={value.serviceType} onChange={(e) => onChange({ serviceType: e.target.value })} className={inputClass}>
            <option value="">Ei tiedossa</option>
            {JOB_SERVICE_TYPES.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={id('size')} className={labelClass}>Kokoluokka</label>
          <select id={id('size')} value={value.apartmentSize} onChange={(e) => onChange({ apartmentSize: e.target.value })} className={inputClass}>
            <option value="">Ei tiedossa</option>
            {APARTMENT_SIZES.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
        </div>
        {numberInput('crewSize', 'Muuttajia')}
        {numberInput('squareMeters', 'Pinta-ala m²')}
        {numberInput('volumeM3', 'Tilavuus m³')}
      </div>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {numberInput('floorFrom', 'Kerros (lähtö)', '0 = katutaso')}
        {elevatorSelect('elevatorFrom', 'Hissi (lähtö)')}
        {numberInput('floorTo', 'Kerros (kohde)', '0 = katutaso')}
        {elevatorSelect('elevatorTo', 'Hissi (kohde)')}
      </div>

      <fieldset>
        <legend className={labelClass}>Lisäpalvelut</legend>
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-sm text-gray-800 dark:text-gray-200">
          {(
            [
              ['disassembly', 'Purku ja kasaus'],
              ['packing', 'Pakkaus'],
              ['cleaning', 'Muuttosiivous'],
            ] as const
          ).map(([name, label]) => (
            <label key={name} className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={value[name]} onChange={(e) => onChange({ [name]: e.target.checked })} className="h-5 w-5" />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      <div>
        <label htmlFor={id('items')} className={labelClass}>Tavarat</label>
        <p className="text-xs text-gray-500 dark:text-gray-400">Yksi tavara riviä kohden, esim. "Sohva × 2".</p>
        <textarea
          id={id('items')}
          rows={5}
          maxLength={4000}
          value={value.items}
          onChange={(e) => onChange({ items: e.target.value })}
          placeholder={'Kolmen istuttava sohva × 1\nParisänky 160 cm × 1\nPakastin × 1'}
          className={textareaClass}
        />
      </div>

      <div>
        <label htmlFor={id('stops')} className={labelClass}>Lisäkohteet</label>
        <p className="text-xs text-gray-500 dark:text-gray-400">Muut nouto- tai vientiosoitteet, yksi riviä kohden.</p>
        <textarea id={id('stops')} rows={2} maxLength={1000} value={value.additionalStops} onChange={(e) => onChange({ additionalStops: e.target.value })} className={textareaClass} />
      </div>

      <div>
        <label htmlFor={id('other')} className={labelClass}>Muut tiedot partiolle</label>
        <p className="text-xs text-gray-500 dark:text-gray-400">Kantomatka, pysäköinti, laatikot, varastointi, raskaat esineet. Yksi asia riviä kohden, ei hintoja.</p>
        <textarea id={id('other')} rows={3} maxLength={2000} value={value.otherDetails} onChange={(e) => onChange({ otherDetails: e.target.value })} className={textareaClass} />
      </div>

      <div>
        <label htmlFor={id('message')} className={labelClass}>Asiakkaan viesti</label>
        <textarea id={id('message')} rows={3} maxLength={2000} value={value.customerMessage} onChange={(e) => onChange({ customerMessage: e.target.value })} className={textareaClass} />
      </div>
    </div>
  );
}
