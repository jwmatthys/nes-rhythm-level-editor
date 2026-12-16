import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import musicSchema from '../../schemas/music-v1.schema.json'
import rhythmLevelSchema from '../../schemas/rhythm-level-v1.schema.json'

const ajv = new Ajv2020({ allErrors: true, strict: false })
addFormats(ajv)
ajv.addSchema(musicSchema)
const validateMusic = ajv.compile(musicSchema)
const validateRhythmLevel = ajv.compile(rhythmLevelSchema)

export function validateMusicSchema(value: unknown): readonly string[] {
  validateMusic(value)
  return (validateMusic.errors ?? []).map((error) =>
    `${error.instancePath || '/'} ${error.message ?? 'is invalid'}`,
  )
}

export function validateRhythmLevelSchema(value: unknown): readonly string[] {
  validateRhythmLevel(value)
  return (validateRhythmLevel.errors ?? []).map((error) =>
    `${error.instancePath || '/'} ${error.message ?? 'is invalid'}`,
  )
}
