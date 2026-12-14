import React, { useState } from 'react'
import { Icon } from '../Icon'
import { StudioModal } from './StudioModal'
import type { LiveParticipant, LiveSessionController } from './useLiveSession'

interface ShareDialogProps {
  controller: LiveSessionController
  kind: 'design' | 'docs'
  onClose: () => void
  notify: (message: string, kind?: 'info' | 'success' | 'error' | 'warning') => void
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('')
}

const ParticipantRow: React.FC<{ participant: LiveParticipant }> = ({ participant }) => (
  <li className="studio-participant">
    <span className="studio-participant-dot" style={{ background: participant.color }}>
      {initials(participant.name) || 'A'}
    </span>
    <span className="studio-participant-name">{participant.name}</span>
    {participant.isHost && <span className="studio-badge">Host</span>}
  </li>
)

export const ShareDialog: React.FC<ShareDialogProps> = ({ controller, kind, onClose, notify }) => {
  const { session, hosting, connecting, error, participants } = controller
  const [invite, setInvite] = useState('')
  const [joinName, setJoinName] = useState('')

  const copyInvite = async () => {
    if (!session) return
    try {
      await navigator.clipboard.writeText(session.invite)
      notify('Invite link copied. Any Ariadne on this network can join.', 'success')
    } catch {
      notify('Could not copy. Select the invite link and copy it manually.', 'warning')
    }
  }

  const startHosting = async () => {
    const info = await controller.host()
    if (info) notify('Live session started.', 'success')
  }

  const join = async () => {
    const connected = await controller.join(invite, joinName.trim() || undefined)
    if (connected) setInvite('')
  }

  return (
    <StudioModal
      title={session ? (hosting ? 'You are hosting' : 'Live session') : 'Share this ' + (kind === 'design' ? 'design' : 'document')}
      subtitle={
        session
          ? session.title
          : 'A local-first session over your network. No account, no cloud round-trip.'
      }
      onClose={onClose}
      footer={
        session ? (
          <button className="secondary-btn small danger" onClick={() => void controller.stop()}>
            {hosting ? 'End session' : 'Leave session'}
          </button>
        ) : undefined
      }
    >
      {session ? (
        <div className="studio-share-live">
          <div className="studio-live-status">
            <span className="studio-live-pulse" />
            <div>
              <strong>{hosting ? 'Hosting live' : 'Connected live'}</strong>
              <span>
                {participants.length} {participants.length === 1 ? 'person' : 'people'} in this session
              </span>
            </div>
          </div>

          <label className="studio-field">
            <span>Invite link</span>
            <div className="studio-copy-row">
              <input readOnly value={session.invite} onFocus={(event) => event.currentTarget.select()} />
              <button className="secondary-btn small" onClick={() => void copyInvite()}>
                <Icon name="copy" size={13} /> Copy
              </button>
            </div>
          </label>
          <p className="studio-hint">
            Open the link in Ariadne on another computer on the same network. The browser routes it straight into this
            {' '}
            {kind === 'design' ? 'canvas' : 'document'}.
          </p>

          <div className="studio-participants">
            <div className="studio-panel-head">
              <span>In this session</span>
              <small>{session.roomId}</small>
            </div>
            <ul>
              {participants.map((participant) => (
                <ParticipantRow key={participant.clientId} participant={participant} />
              ))}
              {participants.length === 0 && <li className="studio-hint">Waiting for someone to join…</li>}
            </ul>
          </div>
        </div>
      ) : (
        <div className="studio-share-setup">
          <section className="studio-share-card">
            <div className="studio-share-icon">
              <Icon name="globe" size={18} />
            </div>
            <div>
              <strong>Host a live session</strong>
              <p>
                Start a room on this machine and share one link. Edits, cursors and presence stay on your LAN.
              </p>
            </div>
            <button className="primary-btn small" onClick={() => void startHosting()} disabled={connecting}>
              {connecting ? 'Starting…' : 'Start hosting'}
            </button>
          </section>

          <div className="studio-divider-label"><span>or join with an invite</span></div>

          <section className="studio-share-card column">
            <label className="studio-field">
              <span>Your name</span>
              <input
                value={joinName}
                onChange={(event) => setJoinName(event.target.value)}
                placeholder="e.g. Sam"
                maxLength={40}
              />
            </label>
            <label className="studio-field">
              <span>Invite link</span>
              <textarea
                value={invite}
                onChange={(event) => setInvite(event.target.value)}
                placeholder="ariadne://live?kind=…"
                rows={3}
              />
            </label>
            <button className="secondary-btn small" onClick={() => void join()} disabled={!invite.trim() || connecting}>
              <Icon name="external" size={13} /> {connecting ? 'Connecting…' : 'Join session'}
            </button>
          </section>

          {error && <p className="studio-error">{error}</p>}
        </div>
      )}
    </StudioModal>
  )
}
