/**
 * FaceCamera.js
 * ─────────────
 * Live face recognition for attendance marking with:
 *  • Real-time guidance bar (lighting, alignment, blur)
 *  • Confidence meter + student info card on match
 *  • Timeout handling (auto-error after 40s)
 *  • Manual fallback button after 15s of no match
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useFaceRecognition } from '../../hooks/useFaceRecognition';
import { studentService, attendanceService } from '../../services/api.service';
import toast from 'react-hot-toast';
import Button from './Button';

const GUIDANCE_COLOUR = { ok:'#10b981', warning:'#f59e0b', error:'#ef4444', default:'#3b82f6' };
const SCAN_TIMEOUT_S  = 40;  // hard timeout
const HINT_AFTER_S    = 15;  // show manual fallback hint

const FaceCamera = ({ classId, onSuccess, onCancel, onManualFallback }) => {
  const [phase,          setPhase]          = useState('idle');   // idle|loading|scanning|matched|done|error
  const [matchedStudent, setMatchedStudent] = useState(null);
  const [errorMsg,       setErrorMsg]       = useState('');
  const [marking,        setMarking]        = useState(false);
  const [elapsed,        setElapsed]        = useState(0);

  const timerRef = useRef(null);

  const {
    modelsLoaded, modelError,
    videoRef, canvasRef,
    faceGuidance,
    startCamera, stopCamera,
    startRecognition, stopRecognition,
    setDetectionResult,
  } = useFaceRecognition();

  // ── Elapsed counter ───────────────────────────────────────────────────────────
  useEffect(() => {
    if (phase !== 'scanning') { setElapsed(0); return; }
    timerRef.current = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(timerRef.current);
  }, [phase]);

  // ── Hard timeout ──────────────────────────────────────────────────────────────
  useEffect(() => {
    if (phase === 'scanning' && elapsed >= SCAN_TIMEOUT_S) {
      stopCamera(); stopRecognition();
      setPhase('error');
      setErrorMsg('Face not recognised within the time limit. Please try again or use manual attendance.');
    }
  }, [elapsed, phase, stopCamera, stopRecognition]);

  // ── Start flow once models ready ──────────────────────────────────────────────
  const startFlow = useCallback(async () => {
    try {
      setPhase('loading');
      setErrorMsg('');
      setMatchedStudent(null);
      setDetectionResult(null);
      setElapsed(0);

      await startCamera();

      const res         = await studentService.getAllDescriptors();
      const descriptors = res.data.descriptors;

      if (!descriptors?.length) {
        throw new Error('No faces are registered in the system yet. Students must register their face first.');
      }

      setPhase('scanning');
      await startRecognition(descriptors, (result) => {
        setMatchedStudent(result);
        setPhase('matched');
      });
    } catch (err) {
      setErrorMsg(err.message || 'Could not start face recognition.');
      setPhase('error');
      stopCamera();
    }
  }, [startCamera, startRecognition, stopCamera, setDetectionResult]);

  useEffect(() => {
    if (modelsLoaded && phase === 'idle') startFlow();
  }, [modelsLoaded, phase, startFlow]);

  // ── Mark attendance ───────────────────────────────────────────────────────────
  const handleMark = async () => {
    if (!matchedStudent) return;
    try {
      setMarking(true);
      await attendanceService.mark({
        studentId:  matchedStudent.studentId,
        classId:    classId || undefined,
        confidence: matchedStudent.confidence,
        method:     'face_recognition',
      });
      stopCamera();
      setPhase('done');
      toast.success(`✅ Attendance marked for ${matchedStudent.name}`);
      onSuccess && onSuccess(matchedStudent);
    } catch (err) {
      if (err.response?.status === 409) {
        toast('Attendance already marked for today ✓', { icon: 'ℹ️' });
        stopCamera(); setPhase('done');
        onSuccess && onSuccess(matchedStudent);
      } else {
        const msg = err.response?.data?.message || 'Failed to mark attendance';
        toast.error(msg); setErrorMsg(msg); setPhase('error');
      }
    } finally { setMarking(false); }
  };

  const handleRetry = () => {
    stopCamera(); stopRecognition();
    setPhase('idle'); setMatchedStudent(null); setErrorMsg(''); setElapsed(0);
  };

  const handleCancel = () => { stopCamera(); stopRecognition(); onCancel && onCancel(); };

  // Guidance display
  const guidance  = faceGuidance;
  const ovalColor = guidance ? (GUIDANCE_COLOUR[guidance.status] || GUIDANCE_COLOUR.default) : GUIDANCE_COLOUR.default;
  const confidence = matchedStudent ? Math.round(matchedStudent.confidence * 100) : 0;
  const confColor  = confidence >= 75 ? 'var(--success)' : confidence >= 55 ? 'var(--warning)' : 'var(--danger)';
  const showManualHint = phase === 'scanning' && elapsed >= HINT_AFTER_S && onManualFallback;

  return (
    <div style={{ background:'var(--bg-card)', border:'1px solid var(--border)', borderRadius:'var(--radius-xl)', overflow:'hidden', maxWidth:700, margin:'0 auto' }}>

      {/* ── Header ── */}
      <div style={{ padding:'1rem 1.5rem', borderBottom:'1px solid var(--border)', background:'var(--bg-secondary)', display:'flex', alignItems:'center', justifyContent:'space-between' }}>
        <div style={{ display:'flex', alignItems:'center', gap:'0.75rem' }}>
          <span style={{ fontSize:'1.3rem' }}>📸</span>
          <div>
            <h3 style={{ fontSize:'1rem', fontWeight:700 }}>Face Recognition Attendance</h3>
            <p style={{ fontSize:'0.75rem', color:'var(--text-muted)' }}>
              {phase === 'idle'    && 'Initialising...'}
              {phase === 'loading' && 'Starting camera...'}
              {phase === 'scanning'&& `Scanning for ${elapsed}s — look at the camera`}
              {phase === 'matched' && 'Face matched! Confirm to record attendance'}
              {phase === 'done'    && 'Attendance recorded ✓'}
              {phase === 'error'   && 'Recognition failed'}
            </p>
          </div>
        </div>
        <button onClick={handleCancel} style={{ background:'var(--bg-hover)', border:'1px solid var(--border)', color:'var(--text-muted)', width:28, height:28, borderRadius:6, display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', fontSize:'0.9rem' }}>✕</button>
      </div>

      {modelError && (
        <div style={{ padding:'0.85rem 1.25rem', background:'var(--danger-bg)', color:'var(--danger)', fontSize:'0.82rem' }}>⚠ {modelError}</div>
      )}

      {/* ── Loading/Idle spinner ── */}
      {['idle', 'loading'].includes(phase) && (
        <div style={{ padding:'3.5rem', textAlign:'center', display:'flex', flexDirection:'column', alignItems:'center', gap:'1rem' }}>
          <div className="spinner" style={{ width:44, height:44 }} />
          <p style={{ color:'var(--text-secondary)', fontWeight:500 }}>
            {phase === 'idle' ? 'Loading face recognition models...' : 'Starting camera & loading registered faces...'}
          </p>
          <p style={{ fontSize:'0.78rem', color:'var(--text-muted)' }}>First load may take a few seconds</p>
        </div>
      )}

      {/* ── Camera feed ── */}
      {['scanning', 'matched'].includes(phase) && (
        <div style={{ position:'relative', background:'#000' }}>
          <video ref={videoRef} autoPlay muted playsInline style={{ width:'100%', display:'block', maxHeight:370, objectFit:'cover' }} />
          <canvas ref={canvasRef} style={{ position:'absolute', top:0, left:0, width:'100%', height:'100%', pointerEvents:'none' }} />

          {/* Rectangle scan guide */}
          {phase === 'scanning' && (
            <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center', pointerEvents:'none' }}>
              <div style={{
                width: 260, height: 320,
                border: `3px solid ${ovalColor}`,
                borderRadius: '12px',
                boxShadow: `0 0 0 2000px rgba(0,0,0,0.38), 0 0 24px ${ovalColor}55`,
                animation: 'rectPulse 2s ease infinite',
                transition: 'border-color 0.3s',
                position: 'relative',
              }}>
                {[
                  { top:0, left:0, borderTop:`4px solid ${ovalColor}`, borderLeft:`4px solid ${ovalColor}`, borderRadius:'10px 0 0 0' },
                  { top:0, right:0, borderTop:`4px solid ${ovalColor}`, borderRight:`4px solid ${ovalColor}`, borderRadius:'0 10px 0 0' },
                  { bottom:0, left:0, borderBottom:`4px solid ${ovalColor}`, borderLeft:`4px solid ${ovalColor}`, borderRadius:'0 0 0 10px' },
                  { bottom:0, right:0, borderBottom:`4px solid ${ovalColor}`, borderRight:`4px solid ${ovalColor}`, borderRadius:'0 0 10px 0' },
                ].map((s, i) => (
                  <div key={i} style={{ position:'absolute', width:28, height:28, ...s }} />
                ))}
              </div>
            </div>
          )}

          {/* Timeout progress bar */}
          {phase === 'scanning' && (
            <div style={{ position:'absolute', top:0, left:0, right:0, height:3, background:'rgba(255,255,255,0.1)' }}>
              <div style={{ height:'100%', background: elapsed < 20 ? 'var(--accent)' : elapsed < 30 ? 'var(--warning)' : 'var(--danger)', width:`${(elapsed/SCAN_TIMEOUT_S)*100}%`, transition:'width 1s linear, background 0.5s' }} />
            </div>
          )}

          {/* ── Guidance bar ── */}
          <div style={{ position:'absolute', bottom:0, left:0, right:0, background:'rgba(0,0,0,0.82)', padding:'0.65rem 1rem', display:'flex', alignItems:'center', gap:'0.75rem' }}>
            <div style={{ width:10, height:10, borderRadius:'50%', flexShrink:0, background: ovalColor, animation:'pulseDot 1.4s ease infinite' }} />
            <span style={{ color:'white', fontSize:'0.82rem', flex:1 }}>
              {guidance?.message || '👤 Centre your face in the oval'}
            </span>
            {guidance?.status === 'ok' && (
              <span style={{ background:'rgba(16,185,129,0.3)', color:'#10b981', fontSize:'0.72rem', fontWeight:700, padding:'2px 8px', borderRadius:999 }}>ALIGNED</span>
            )}
          </div>
        </div>
      )}

      {/* ── Match result ── */}
      {phase === 'matched' && matchedStudent && (
        <div style={{ padding:'1.1rem 1.5rem', background:'linear-gradient(135deg,rgba(16,185,129,0.1),rgba(16,185,129,0.04))', borderTop:'1px solid rgba(16,185,129,0.2)', display:'flex', alignItems:'center', gap:'1.25rem', flexWrap:'wrap' }}>
          <div style={{ width:52, height:52, borderRadius:14, flexShrink:0, background:'rgba(16,185,129,0.2)', border:'2px solid rgba(16,185,129,0.4)', display:'flex', alignItems:'center', justifyContent:'center', fontWeight:800, fontSize:'1.4rem', color:'var(--success)' }}>
            {matchedStudent.name?.[0]?.toUpperCase() || '?'}
          </div>
          <div style={{ flex:1, minWidth:0 }}>
            <p style={{ fontWeight:700, fontSize:'1.05rem', color:'var(--success)' }}>{matchedStudent.name}</p>
            <p style={{ fontSize:'0.8rem', color:'var(--text-secondary)', marginTop:2 }}>Roll: <strong>{matchedStudent.rollNumber}</strong></p>
          </div>
          <div style={{ textAlign:'center', minWidth:90 }}>
            <p style={{ fontSize:'0.68rem', color:'var(--text-muted)', textTransform:'uppercase', letterSpacing:'0.05em', marginBottom:4 }}>Confidence</p>
            <p style={{ fontSize:'2.2rem', fontWeight:900, color:confColor, fontFamily:'var(--font-display)', lineHeight:1 }}>{confidence}%</p>
            <div style={{ height:4, background:'var(--bg-secondary)', borderRadius:99, marginTop:6, overflow:'hidden' }}>
              <div style={{ height:'100%', borderRadius:99, background:confColor, width:`${confidence}%`, transition:'width 0.5s' }} />
            </div>
          </div>
        </div>
      )}

      {/* ── Manual fallback hint ── */}
      {showManualHint && (
        <div style={{ padding:'0.75rem 1.5rem', background:'var(--warning-bg)', borderTop:'1px solid rgba(245,158,11,0.2)', display:'flex', alignItems:'center', gap:'0.75rem', flexWrap:'wrap' }}>
          <span style={{ fontSize:'1rem' }}>⏱</span>
          <span style={{ flex:1, fontSize:'0.82rem', color:'var(--warning)' }}>
            Taking too long? You can switch to manual attendance.
          </span>
          <Button variant="warning" size="sm" onClick={onManualFallback}>Use Manual</Button>
        </div>
      )}

      {/* ── Done ── */}
      {phase === 'done' && (
        <div style={{ padding:'3rem', textAlign:'center', display:'flex', flexDirection:'column', alignItems:'center', gap:'0.75rem' }}>
          <div style={{ fontSize:'3.5rem' }}>🎉</div>
          <h3 style={{ color:'var(--success)', fontFamily:'var(--font-display)' }}>Attendance Marked!</h3>
          <p style={{ color:'var(--text-secondary)', fontSize:'0.875rem' }}>
            <strong>{matchedStudent?.name}</strong> — {new Date().toLocaleDateString('en-IN', { dateStyle:'long' })}
          </p>
          <p style={{ fontSize:'0.78rem', color:'var(--text-muted)' }}>Confidence: {confidence}%</p>
        </div>
      )}

      {/* ── Error ── */}
      {phase === 'error' && (
        <div style={{ padding:'2rem', display:'flex', flexDirection:'column', alignItems:'center', gap:'0.75rem' }}>
          <div style={{ fontSize:'2.5rem' }}>❌</div>
          <p style={{ color:'var(--danger)', fontWeight:600, textAlign:'center', maxWidth:400 }}>{errorMsg}</p>
          <div style={{ background:'var(--bg-secondary)', border:'1px solid var(--border)', borderRadius:'var(--radius)', padding:'0.9rem 1.1rem', fontSize:'0.8rem', color:'var(--text-secondary)', maxWidth:400, width:'100%', textAlign:'left' }}>
            <p style={{ fontWeight:700, marginBottom:'0.4rem' }}>💡 Common fixes:</p>
            {['Register your face first (if not done)', 'Improve lighting — avoid sitting against a window', 'Move closer or centred to the camera', 'Re-register face in better lighting conditions'].map((t) => (
              <p key={t} style={{ marginBottom:3 }}>• {t}</p>
            ))}
          </div>
          {onManualFallback && (
            <p style={{ fontSize:'0.82rem', color:'var(--text-muted)' }}>
              Or ask your teacher to mark attendance manually.
            </p>
          )}
        </div>
      )}

      {/* ── Actions ── */}
      <div style={{ padding:'1rem 1.5rem', borderTop:'1px solid var(--border)', display:'flex', gap:'0.75rem', justifyContent:'flex-end', flexWrap:'wrap' }}>
        {phase === 'matched' && (
          <><Button variant="secondary" onClick={handleRetry}>Retry Scan</Button>
          <Button variant="success" loading={marking} onClick={handleMark} style={{ boxShadow:'0 0 16px rgba(16,185,129,0.3)' }}>
            ✓ Confirm Attendance
          </Button></>
        )}
        {phase === 'error' && (
          <><Button variant="secondary" onClick={handleCancel}>Cancel</Button>
          <Button variant="primary" onClick={handleRetry}>Try Again</Button></>
        )}
        {phase === 'done' && <Button variant="primary" onClick={handleCancel}>Close</Button>}
        {['idle', 'loading', 'scanning'].includes(phase) && <Button variant="secondary" onClick={handleCancel}>Cancel</Button>}
      </div>

      <style>{`
        @keyframes rectPulse { 0%,100%{opacity:1;transform:scale(1)} 50%{opacity:0.8;transform:scale(1.01)} }
        @keyframes pulseDot  { 0%,100%{opacity:1;transform:scale(1)} 50%{opacity:0.5;transform:scale(0.8)} }
      `}</style>
    </div>
  );
};

export default FaceCamera;
