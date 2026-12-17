import { useEffect, useRef, useState } from 'react'
import type { CompositionMetadata, LevelDifficulty } from '../domain/types'
import type { ProjectSession } from '../app/projectSession'

const difficulties: readonly LevelDifficulty[] = ['easy', 'intermediate', 'hard', 'extreme']
const NAME_LIMIT = 200
const DESCRIPTION_LIMIT = 4000

export function ProjectInformation({ project, onClose, editingLocked = false }: {
  project: ProjectSession
  onClose: () => void
  editingLocked?: boolean
}) {
  const initial = project.getSnapshot().session
  const [title, setTitle] = useState(initial.metadata.title)
  const [composer, setComposer] = useState(initial.metadata.composer)
  const [difficulty, setDifficulty] = useState<string>(initial.difficulty)
  const [description, setDescription] = useState(initial.metadata.description ?? '')
  const [submitted, setSubmitted] = useState(false)
  const dialog = useRef<HTMLDivElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    titleInput.current?.focus()
    return () => {
      queueMicrotask(() => {
        const target = previous?.isConnected && previous !== document.body
          ? previous
          : document.querySelector<HTMLElement>('[data-project-title]')
        target?.focus()
      })
    }
  }, [])

  const titleError = !title.trim() ? 'Enter a title.' : title.trim().length > NAME_LIMIT ? `Use at most ${NAME_LIMIT} characters.` : ''
  const composerError = !composer.trim() ? 'Enter a composer or author.' : composer.trim().length > NAME_LIMIT ? `Use at most ${NAME_LIMIT} characters.` : ''
  const chosenDifficulty = difficulties.find((value) => value === difficulty)
  const difficultyError = !chosenDifficulty ? 'Choose a difficulty.' : ''
  const descriptionError = description.length > DESCRIPTION_LIMIT ? `Use at most ${DESCRIPTION_LIMIT} characters.` : ''

  function submit(event: React.FormEvent) {
    event.preventDefault()
    if (project.isEditingLocked()) return
    setSubmitted(true)
    if (titleError || composerError || !chosenDifficulty || descriptionError) return
    const metadata: CompositionMetadata = { title: title.trim(), composer: composer.trim() }
    if (description !== '' || initial.metadata.description !== undefined) metadata.description = description
    project.dispatch({ type: 'set-metadata', metadata, difficulty: chosenDifficulty })
    onClose()
  }

  function handleKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    } else if (event.key === 'Tab') {
      const controls = dialog.current?.querySelectorAll<HTMLElement>('input, select, textarea, button')
      if (!controls?.length) return
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
  }

  return (
    <div className="project-info-overlay">
      <div className="project-info-dialog" role="dialog" aria-modal="true" aria-labelledby="project-info-title" ref={dialog} onKeyDown={handleKeyDown}>
        <div className="project-info-heading">
          <h1 id="project-info-title">Project Information</h1>
          <button type="button" aria-label="Close Project Information" onClick={onClose}>×</button>
        </div>
        <form noValidate onSubmit={submit}>
          <label htmlFor="project-title">Title</label>
          <input id="project-title" ref={titleInput} required disabled={editingLocked} value={title} onChange={(event) => setTitle(event.target.value)} aria-invalid={submitted && !!titleError} aria-describedby={submitted && titleError ? 'project-title-error' : undefined} />
          {submitted && titleError && <span id="project-title-error" className="field-error" role="alert">{titleError}</span>}
          <label htmlFor="project-composer">Composer/Author</label>
          <input id="project-composer" required disabled={editingLocked} value={composer} onChange={(event) => setComposer(event.target.value)} aria-invalid={submitted && !!composerError} aria-describedby={submitted && composerError ? 'project-composer-error' : undefined} />
          {submitted && composerError && <span id="project-composer-error" className="field-error" role="alert">{composerError}</span>}
          <label htmlFor="project-difficulty">Level Difficulty</label>
          <select id="project-difficulty" required disabled={editingLocked} value={difficulty} onChange={(event) => setDifficulty(event.target.value)} aria-invalid={submitted && !!difficultyError} aria-describedby={submitted && difficultyError ? 'project-difficulty-error' : undefined}>
            {difficulties.map((value) => <option key={value} value={value}>{value[0].toUpperCase() + value.slice(1)}</option>)}
          </select>
          {submitted && difficultyError && <span id="project-difficulty-error" className="field-error" role="alert">{difficultyError}</span>}
          <label htmlFor="project-description">Description</label>
          <textarea id="project-description" rows={3} disabled={editingLocked} value={description} onChange={(event) => setDescription(event.target.value)} aria-invalid={submitted && !!descriptionError} aria-describedby={submitted && descriptionError ? 'project-description-error' : undefined} />
          {submitted && descriptionError && <span id="project-description-error" className="field-error" role="alert">{descriptionError}</span>}
          <div className="project-info-actions">
            <button type="button" onClick={onClose}>Cancel</button>
            <button type="submit" className="primary-button" disabled={editingLocked}>Save Changes</button>
          </div>
        </form>
      </div>
    </div>
  )
}
