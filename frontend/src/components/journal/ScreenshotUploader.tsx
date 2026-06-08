import { useRef, useState } from 'react'
import { uploadScreenshot, deleteScreenshot, screenshotUrl } from '../../services/api'
import styles from './ScreenshotUploader.module.css'

interface Props {
  tradeId: string
  screenshots: string[]
  onUpdate: (screenshots: string[]) => void
}

export default function ScreenshotUploader({ tradeId, screenshots, onUpdate }: Props) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [lightbox, setLightbox] = useState<string | null>(null)

  const handleFile = async (file: File) => {
    if (!file.type.startsWith('image/')) return
    setUploading(true)
    try {
      const res = await uploadScreenshot(tradeId, file)
      onUpdate(res.screenshots)
    } catch (e) {
      console.error('Upload failed', e)
    } finally {
      setUploading(false)
    }
  }

  const handleDelete = async (path: string) => {
    const filename = path.split('/')[1]
    const res = await deleteScreenshot(tradeId, filename)
    onUpdate(res.screenshots)
  }

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer.files[0]
    if (file) handleFile(file)
  }

  return (
    <div className={styles.wrap}>
      {screenshots.length > 0 && (
        <div className={styles.grid}>
          {screenshots.map(path => (
            <div key={path} className={styles.thumb}>
              <img
                src={screenshotUrl(path)}
                alt="Trade screenshot"
                className={styles.img}
                onClick={() => setLightbox(screenshotUrl(path))}
              />
              <button
                className={styles.deleteBtn}
                onClick={() => handleDelete(path)}
                title="Remove screenshot"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      <div
        className={`${styles.dropzone} ${dragging ? styles.dragging : ''}`}
        onDragOver={e => { e.preventDefault(); setDragging(true) }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        onClick={() => fileRef.current?.click()}
      >
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={e => { if (e.target.files?.[0]) handleFile(e.target.files[0]) }}
        />
        <span className={styles.dropIcon}>+</span>
        <span className={styles.dropText}>
          {uploading ? 'Uploading...' : 'Drop screenshot or click to upload'}
        </span>
      </div>

      {lightbox && (
        <div className={styles.lightboxBg} onClick={() => setLightbox(null)}>
          <div className={styles.lightboxInner} onClick={e => e.stopPropagation()}>
            <img src={lightbox} alt="Screenshot" className={styles.lightboxImg} />
            <button className={styles.lightboxClose} onClick={() => setLightbox(null)}>✕</button>
          </div>
        </div>
      )}
    </div>
  )
}
