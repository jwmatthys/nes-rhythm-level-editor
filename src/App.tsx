import { APPLICATION_DESCRIPTION, APPLICATION_NAME } from './app/application'
import './App.css'

function App() {
  return (
    <main className="placeholder">
      <h1>{APPLICATION_NAME}</h1>
      <p>{APPLICATION_DESCRIPTION}</p>
      <span>Foundation</span>
    </main>
  )
}

export default App
