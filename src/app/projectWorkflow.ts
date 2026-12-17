import { ProjectPersistenceError } from './projectPersistence'

export function projectFilename(title: string): string {
  let name = Array.from(title)
    .filter((character) => (character.codePointAt(0) ?? 0) >= 32 && !/[<>:"/\\|?*]/.test(character))
    .join('').trim()
  name = Array.from(name)
    .slice(0, 60).join('').replace(/[. ]+$/, '')
  if (!name) name = 'Untitled'
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name += '-project'
  return `${name}.pwnme`
}

export function projectErrorMessage(error: unknown, operation: 'open' | 'save' | 'import' | 'close'): string {
  if (error instanceof ProjectPersistenceError) {
    switch (error.code) {
      case 'permission_denied':
        return 'Permission denied. Choose an accessible project location.'
      case 'not_found':
        return 'The project file or destination is unavailable.'
      case 'unsupported_version':
        return 'This project version is not supported by this editor.'
      case 'invalid_project':
        return operation === 'save'
          ? 'The project could not be saved because its data is invalid.'
          : 'This is not a valid project file, or the file is damaged.'
      case 'durability_uncertain':
        return 'The file may have been replaced, but its durability is uncertain. Save again.'
      case 'invalid_path':
        return 'Choose a project filename ending in .pwnme.'
      case 'same_file':
        return 'Choose a different file for the upgraded project.'
      case 'too_large':
        return 'The project is too large to open or save.'
      case 'storage_full':
        return 'There is not enough storage space to save the project.'
    }
  }
  switch (operation) {
    case 'open': return 'Could not open the project. Check that the file is accessible.'
    case 'save': return 'Could not save the project. Check the destination and try again.'
    case 'import': return 'Could not import the composition. Check that the source file is accessible.'
    case 'close': return 'Could not close the editor. Please try again.'
  }
}
