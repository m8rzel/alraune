// Pair with another own computer: compare the code on both, confirm on both. Only then keys and sign-ins are exchanged.
// Right after it the list of existing connectors is offered.
import { useState } from 'react'
import { t } from '@shared/i18n'
import { act, useApi } from '../../lib/api'
import { BringDialog } from '../hub/BringConnectors'
import { SafetyCode } from '../share/parts'
import { Button, Modal, Spinner } from '../ui'

export function PairDialog({ device, onClose }: { device: { id: string; name: string }; onClose: () => void }) {
  const code = useApi('devices.pairingCode', [device.id])
  const [busy, setBusy] = useState(false)
  const [paired, setPaired] = useState(false)
  const pair = async () => {
    if (!code.data) return
    setBusy(true)
    const ok = await act('devices.pair', device.id, code.data)
    setBusy(false)
    if (ok) setPaired(true)
    else code.reload()
  }
  if (paired) return <BringDialog device={device} onClose={onClose} />
  return (
    <Modal
      title={t('Pair with {device}', { device: device.name })}
      onClose={onClose}
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={busy || !code.data} onClick={() => void pair()}>
            {busy && <Spinner />} {t('The code is the same')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13px] leading-normal">
        <p className="m-0">{t('Open Settings → Devices on {device} and choose “Pair” there too. Confirm on both if the code is the same.', { device: device.name })}</p>
        {code.data ? <SafetyCode code={code.data} /> : code.error ? <span className="text-muted">{code.error}</span> : <Spinner />}
        <p className="m-0 text-xs text-muted">{t('Needed only once. After that, connectors with their keys and sign-ins can go to this device.')}</p>
      </div>
    </Modal>
  )
}
