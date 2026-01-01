
import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { Upload, Thermometer, Zap, Loader2, Image, CheckCircle, Activity, Camera, AlertCircle, FileText, Wrench, LayoutDashboard, ArrowLeft, Trash2, MapPin, RefreshCw, X, Ruler, MousePointer2, Scan, FileSpreadsheet, Download } from 'lucide-react';
import jsPDF from 'jspdf';
import { generateThermalImage, analyzeImageDetails, measureDistance, MeasurementResult, ImageAnalysis } from './services/geminiService';
import { fileToBase64, base64ToFile } from './utils/fileUtils';
import { saveReportToDB, getAllReportsFromDB, clearReportsFromDB, saveLocationToStorage, getLocationFromStorage } from './services/db';
import CameraCapture from './components/CameraCapture';
import AnnotatedImage from './components/AnnotatedImage';
import ReportsDashboard, { Report } from './components/ReportsDashboard';
import ARMeasureComponent from './components/ARMeasureComponent';

const PLACEHOLDER_ORIGINAL = "https://placehold.co/600x400/1a1a1a/333333?text=Original+Image";
const PLACEHOLDER_THERMAL = "https://placehold.co/600x400/333333/1a1a1a?text=Thermal+Map";

interface Point { x: number; y: number; }

const StepperComp = ({ stepId, icon: Icon, name, description, currentStep }: { stepId: number; icon: any; name: string; description: string; currentStep: number }) => {
  const isActive = (currentStep as number) === (stepId as number);
  const isComplete = (currentStep as number) > (stepId as number);
  const isReportStep = (stepId as number) === 2 && (currentStep as number) === 3;
  return (
    <div className={`flex items-center space-x-3 p-3 rounded-2xl transition-all border backdrop-blur-sm w-full ${isActive || isReportStep ? 'bg-orange-500/10 border-orange-500/30' : 'bg-white/5 border-white/5'}`}>
      <div className={`flex items-center justify-center w-12 h-12 rounded-full flex-shrink-0 transition-colors ${isActive || isReportStep ? 'bg-orange-500 text-white shadow-lg' : isComplete ? 'bg-green-500 text-white' : 'bg-white/10 text-white/40'}`}>
        {isComplete ? <CheckCircle size={22} /> : <Icon size={22} />}
      </div>
      <div className="flex flex-col pt-1">
        <h3 className={`font-bold text-sm ${isActive || isReportStep ? 'text-white' : 'text-white/60'}`}>{name}</h3>
        <p className={`text-[10px] ${isActive || isReportStep ? 'text-white/80' : 'text-white/40'}`}>{description}</p>
      </div>
    </div>
  );
};

const MeasurementDisplay = ({ label, value, unit }: { label: string; value?: any; unit: string; }) => {
  if (value === undefined || value === null || String(value).trim() === '' || String(value) === '0') return null;
  
  // Clean value from conversational noise
  const cleanVal = String(value).match(/[0-9.-]+/g);
  if (!cleanVal || cleanVal.length === 0) return null;

  const isRange = cleanVal.length >= 2;
  const displayVal = isRange ? `${cleanVal[0]} - ${cleanVal[1]}` : cleanVal[0];

  return (
    <div className="flex flex-col">
      <strong className="text-[9px] uppercase text-white/30 font-black block mb-1 tracking-[0.1em]">{isRange ? `Range ${label}` : label}</strong>
      <span className="text-white font-black text-sm tracking-tight">{displayVal} <span className="text-[10px] text-white/30 font-normal">{unit}</span></span>
    </div>
  );
};

const parseMetricString = (str: string | undefined | null): { min: number; max: number; raw: string } => {
    if (!str) return { min: 0, max: 0, raw: '0' };
    const matches = String(str).match(/[0-9.]+/g);
    if (!matches || matches.length === 0) return { min: 0, max: 0, raw: '0' };
    
    if (matches.length >= 2) {
        const n1 = parseFloat(matches[0]);
        const n2 = parseFloat(matches[1]);
        return { min: Math.min(n1, n2), max: Math.max(n1, n2), raw: `${Math.min(n1, n2)}-${Math.max(n1, n2)}` };
    }
    const v = parseFloat(matches[0]);
    return isNaN(v) ? { min: 0, max: 0, raw: '0' } : { min: v, max: v, raw: String(v) };
};

const App = () => {
  const [view, setView] = useState<'wizard' | 'dashboard'>('wizard');
  const [currentStep, setCurrentStep] = useState<number>(1); 
  const [originalImage, setOriginalImage] = useState<string | null>(null);
  const [originalImageFile, setOriginalImageFile] = useState<File | null>(null);
  const [thermalImage, setThermalImage] = useState<string | null>(null);
  const [distressReport, setDistressReport] = useState<ImageAnalysis | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState('IDLE');
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hoveredIssueIndex, setHoveredIssueIndex] = useState<number | null>(null);
  const [isMeasurementMode, setIsMeasurementMode] = useState(false);
  const [isWebXRMode, setIsWebXRMode] = useState(false);
  const [measurementPhase, setMeasurementPhase] = useState<'capture' | 'selection' | 'result'>('capture');
  const [measurementResult, setMeasurementResult] = useState<MeasurementResult | null>(null);
  const [measurePoints, setMeasurePoints] = useState<{ A: Point | null; B: Point | null }>({ A: null, B: null });
  const [gpsLocation, setGpsLocation] = useState<{ latitude: number; longitude: number } | null>(null);
  const [isGpsLoading, setIsGpsLoading] = useState(false);
  const [reports, setReports] = useState<Report[]>([]);

  const handleGetLocation = useCallback(async (silent = false) => {
    if (!silent) setIsGpsLoading(true);
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
        (pos) => {
            const loc = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
            setGpsLocation(loc); saveLocationToStorage(loc);
            if (!silent) setIsGpsLoading(false);
        },
        () => { if (!silent) setIsGpsLoading(false); },
        { enableHighAccuracy: true, timeout: 15000 }
    );
  }, []);

  useEffect(() => {
    const init = async () => {
       const saved = await getAllReportsFromDB();
       setReports([...saved].sort((a,b) => Number(b.id) - Number(a.id)) as Report[]); 
       const loc = await getLocationFromStorage();
       if (loc) setGpsLocation(loc);
       handleGetLocation(true);
    };
    init();
  }, [handleGetLocation]);

  const handleImageUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      setOriginalImage(URL.createObjectURL(file)); setOriginalImageFile(file);
      setError(null); setCurrentStep(2); setStatusMessage('READY');
    }
  };

  const handleCameraCapture = async (base64Image: string, points?: { A: Point; B: Point }) => {
    const file = base64ToFile(base64Image, `inspect-${Date.now()}.jpg`);
    setOriginalImage(base64Image); setOriginalImageFile(file); setIsCameraOpen(false);
    if (isMeasurementMode && points) {
        setMeasurePoints(points); setMeasurementPhase('result'); setIsLoading(true);
        try {
            const res = await measureDistance(base64Image, file.type, { xA: points.A.x, yA: points.A.y, xB: points.B.x, yB: points.B.y });
            setMeasurementResult(res);
        } catch (e: any) { setError(e.message); }
        setIsLoading(false);
    } else if (isMeasurementMode) {
        setMeasurementPhase('selection');
    } else {
        setCurrentStep(2);
    }
  };

  const handleAnalyse = useCallback(async () => {
    if (originalImageFile) {
        setIsLoading(true); setError(null); setStatusMessage('METROLOGY CORE BUSY');
        try {
            const b64 = await fileToBase64(originalImageFile) as string;
            const [res, thermal] = await Promise.all([
                analyzeImageDetails(b64, originalImageFile.type),
                generateThermalImage(b64, originalImageFile.type)
            ]);
            setThermalImage(thermal); setDistressReport(res);

            let ovMinD = Infinity, ovMaxD = -Infinity, ovMinW = Infinity, ovMaxW = -Infinity;
            res.issues.forEach(issue => {
                const d = parseMetricString(issue.depth);
                if (d.min < ovMinD) ovMinD = d.min; if (d.max > ovMaxD) ovMaxD = d.max;
                const w = parseMetricString(issue.width);
                if (w.min < ovMinW) ovMinW = w.min; if (w.max > ovMaxW) ovMaxW = w.max;
            });

            const nr: Report = {
                id: Date.now(), title: `Inspection #${reports.length + 1}`,
                component: '', direction: '', pier: '', description: res.summary,
                image: thermal, timestamp: new Date().toLocaleString(),
                metrics: {
                    issueCount: res.issues.length,
                    minDepth: ovMinD === Infinity ? 0 : ovMinD, maxDepth: ovMaxD === -Infinity ? 0 : ovMaxD,
                    minWidth: ovMinW === Infinity ? 0 : ovMinW, maxWidth: ovMaxW === -Infinity ? 0 : ovMaxW,
                    totalArea: res.issues.reduce((s, c) => s + (c.area || 0), 0),
                    totalLength: res.issues.reduce((s, c) => s + (parseFloat(parseMetricString(c.length).raw) || 0), 0)
                },
                category: res.issues.length > 0 ? 'Issues Found' : 'Optimal',
                location: gpsLocation ? `${gpsLocation.latitude.toFixed(4)}, ${gpsLocation.longitude.toFixed(4)}` : 'Site Unknown',
                coordinates: gpsLocation || undefined,
                issues: res.issues, recommendations: res.recommendations
            };
            await saveReportToDB(nr); setReports(prev => [nr, ...prev]);
            setIsLoading(false); setCurrentStep(3); setStatusMessage('COMPLETE');
        } catch (err: any) { setError(err.message); setIsLoading(false); }
    }
  }, [originalImageFile, reports.length, gpsLocation]);

  const handleUpdateReport = useCallback(async (id: number | string, updates: Partial<Report>) => {
    const updated = reports.map(r => r.id === id ? { ...r, ...updates } : r);
    setReports(updated);
    const rep = updated.find(r => r.id === id);
    if (rep) await saveReportToDB(rep);
  }, [reports]);

  const triggerDownloadHelper = (blob: Blob, filename: string) => {
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = filename;
    document.body.appendChild(link); link.click();
    setTimeout(() => { document.body.removeChild(link); window.URL.revokeObjectURL(url); }, 500);
  };

  const handleDownloadDashboardReport = (report: Report) => {
    const doc = new jsPDF('p', 'mm', 'a4');
    doc.setFontSize(22).setFont('helvetica', 'bold').text(String(report.title), 20, 20);
    doc.setFontSize(10).setTextColor(100).text(`${report.timestamp} | Issues: ${report.metrics.issueCount}`, 20, 30);
    if(report.coordinates) doc.text(`GPS: ${report.coordinates.latitude.toFixed(5)}, ${report.coordinates.longitude.toFixed(5)}`, 20, 35);
    try { doc.addImage(report.image, 'JPEG', 20, 45, 170, 113); } catch(e){}
    doc.setFontSize(14).setTextColor(0).text("Executive Summary", 20, 170);
    doc.setFontSize(10).text(doc.splitTextToSize(report.description, 170) as string | string[], 20, 180);
    doc.save(`report-${report.id}.pdf`);
  };

  const handleDownloadCSV = useCallback(() => {
    if (reports.length === 0) return;
    const cols = ["Report ID", "Date", "Distress Type", "Length(m)", "Width(mm)", "Depth(mm)", "Area(m2)", "Confidence"];
    let csv = cols.join(",") + "\n";
    reports.forEach(r => {
        if (!r.issues?.length) {
            csv += `${String(r.id)},${r.timestamp},None,0,0,0,0,100%\n`;
        } else {
            r.issues.forEach(issue => {
                const w = parseMetricString(issue.width).raw;
                const d = parseMetricString(issue.depth).raw;
                const l = parseMetricString(issue.length).raw;
                csv += `${String(r.id)},${r.timestamp},${issue.type},${l},${w},${d},${issue.area || 0},${(issue.confidence*100).toFixed(0)}%\n`;
            });
        }
    });
    triggerDownloadHelper(new Blob(["\uFEFF" + csv], { type: 'text/csv;charset=utf-8;' }), `inspection_metrics.csv`);
  }, [reports]);

  const handleReset = () => {
    setCurrentStep(1); setOriginalImage(null); setOriginalImageFile(null); setThermalImage(null);
    setDistressReport(null); setError(null); setIsMeasurementMode(false); setMeasurementResult(null);
    setMeasurementPhase('capture'); setStatusMessage('IDLE');
  };

  const handleStartMeasurementMode = () => {
    setIsMeasurementMode(true);
    setMeasurementPhase('capture');
    setIsCameraOpen(true);
  };

  const handleImageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (measurementPhase !== 'selection') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    if (!measurePoints.A) setMeasurePoints({ ...measurePoints, A: { x, y } });
    else if (!measurePoints.B) setMeasurePoints({ ...measurePoints, B: { x, y } });
  };

  const handleManualMeasurementAnalysis = async () => {
    if (!originalImageFile || !measurePoints.A || !measurePoints.B) return;
    const b64 = await fileToBase64(originalImageFile) as string;
    setIsLoading(true); setStatusMessage('MEASURING');
    try {
        const res = await measureDistance(b64, originalImageFile.type, { xA: measurePoints.A.x, yA: measurePoints.A.y, xB: measurePoints.B.x, yB: measurePoints.B.y });
        setMeasurementResult(res); setMeasurementPhase('result');
    } catch(e: any) { setError(e.message); }
    setIsLoading(false);
  };

  return (
    <div className="min-h-screen bg-[#0f0f0f] text-gray-200 p-4 pb-24 md:p-8">
      {isWebXRMode && <ARMeasureComponent onClose={() => setIsWebXRMode(false)} />}
      <header className="max-w-7xl mx-auto mb-10 flex justify-between items-center bg-[#0f0f0f]/80 backdrop-blur-md p-4 border-b border-white/5 sticky top-0 z-40">
          <div className="flex items-center"><Thermometer className="mr-2 text-orange-500" size={28}/><h1 className="text-xl font-black text-white uppercase tracking-tighter">ThermalAI</h1></div>
          <button onClick={() => setView(view==='wizard'?'dashboard':'wizard')} className="flex items-center px-6 py-2.5 rounded-full font-black uppercase text-[10px] tracking-widest bg-white/5 border border-white/10 text-white active:scale-95 transition-all">
              {view==='dashboard' ? <><ArrowLeft className="mr-2" size={14}/> Back</> : <><LayoutDashboard className="mr-2" size={14}/> Dashboard</>}
          </button>
      </header>

      <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-4 gap-8">
          <div className="lg:col-span-1 space-y-4 hidden lg:block">
             <div className="bg-white/5 p-6 rounded-[32px] border border-white/10">
                 <h2 className="text-[10px] font-black text-white/30 uppercase tracking-[0.3em] mb-6">Workflow</h2>
                 <div className="space-y-4">
                    <StepperComp stepId={1} icon={Camera} name="Source" description="Capture" currentStep={currentStep}/>
                    <StepperComp stepId={2} icon={Thermometer} name="Analysis" description="Metrology" currentStep={currentStep}/>
                 </div>
             </div>
          </div>
          <div className="lg:col-span-3">
              {view === 'wizard' ? (
                <div className="space-y-8">
                    {currentStep === 1 && measurementPhase === 'capture' && !isLoading && (
                        <div className="bg-white/5 border border-white/10 rounded-[40px] p-8 min-h-[500px] flex flex-col items-center justify-center">
                            <label className="flex flex-col items-center justify-center w-full flex-grow border-4 border-dashed border-orange-500/20 bg-white/5 rounded-[40px] cursor-pointer hover:border-orange-500/50 transition-all p-12 group mb-8">
                                <Upload className="text-orange-500 mb-6 group-hover:scale-110 transition-transform" size={64} />
                                <p className="text-white text-2xl font-black uppercase tracking-tighter">Structural Source</p>
                                <input type="file" className="hidden" accept="image/*" onChange={handleImageUpload} />
                            </label>
                            <div className="w-full grid grid-cols-3 gap-4">
                                <button onClick={() => { setIsMeasurementMode(false); setIsCameraOpen(true); }} className="bg-orange-500 py-6 rounded-3xl text-white font-black uppercase text-[10px] tracking-widest active:scale-95 transition-all">Camera</button>
                                <button onClick={handleStartMeasurementMode} className="bg-white/10 py-6 rounded-3xl text-white font-black uppercase text-[10px] tracking-widest active:scale-95 transition-all">Measure</button>
                                <button onClick={() => setIsWebXRMode(true)} className="bg-white/10 py-6 rounded-3xl text-white font-black uppercase text-[10px] tracking-widest active:scale-95 transition-all">WebXR</button>
                            </div>
                        </div>
                    )}

                    {measurementPhase === 'selection' && originalImage && (
                        <div className="bg-[#111] p-10 rounded-[48px] border border-white/10 flex flex-col items-center shadow-2xl">
                             <h3 className="text-2xl font-black text-white uppercase mb-6 flex items-center gap-3"><MousePointer2 className="text-cyan-400"/> Pick Points</h3>
                             <div className="relative rounded-[32px] overflow-hidden border border-white/5 cursor-crosshair mb-8" onClick={handleImageClick}>
                                 <img src={originalImage} className="w-full max-w-2xl h-auto" />
                                 {measurePoints.A && <div className="absolute w-8 h-8 -ml-4 -mt-4 bg-cyan-500 rounded-full border-4 border-white flex items-center justify-center text-[10px] font-black text-white" style={{ left: `${measurePoints.A.x * 100}%`, top: `${measurePoints.A.y * 100}%` }}>A</div>}
                                 {measurePoints.B && <div className="absolute w-8 h-8 -ml-4 -mt-4 bg-orange-500 rounded-full border-4 border-white flex items-center justify-center text-[10px] font-black text-white" style={{ left: `${measurePoints.B.x * 100}%`, top: `${measurePoints.B.y * 100}%` }}>B</div>}
                             </div>
                             <div className="flex gap-4 w-full max-w-md">
                                 <button onClick={() => setMeasurePoints({A:null, B:null})} className="flex-1 py-5 bg-white/5 rounded-3xl font-black uppercase text-xs">Reset</button>
                                 <button onClick={handleManualMeasurementAnalysis} disabled={!measurePoints.A || !measurePoints.B} className="flex-2 py-5 bg-cyan-500 text-black rounded-3xl font-black uppercase text-xs shadow-lg shadow-cyan-500/20">Calculate</button>
                             </div>
                        </div>
                    )}

                    {measurementPhase === 'result' && measurementResult && (
                        <div className="bg-[#111] p-12 rounded-[48px] border border-white/10 flex flex-col items-center shadow-2xl animate-fade-in">
                             <div className="w-20 h-20 bg-cyan-500/10 rounded-full flex items-center justify-center mb-8 border border-cyan-500/20"><Ruler size={40} className="text-cyan-400"/></div>
                             <h3 className="text-4xl font-black text-white uppercase tracking-tighter mb-2">Distance Calculated</h3>
                             <div className="flex items-baseline gap-2 mb-10">
                                 <span className="text-8xl font-black text-white tracking-tight">{measurementResult.crack_length_cm.toFixed(1)}</span>
                                 <span className="text-2xl font-black text-cyan-400 uppercase">cm</span>
                             </div>
                             <button onClick={handleReset} className="w-full max-w-xs py-6 bg-white text-black rounded-3xl font-black uppercase text-xs tracking-widest shadow-xl">New Trace</button>
                        </div>
                    )}

                    {currentStep === 2 && (
                        <div className="bg-white/5 p-8 rounded-[40px] border border-white/10 flex flex-col items-center">
                            <div className="w-full max-w-2xl bg-black rounded-[32px] overflow-hidden border-2 border-orange-500/20 mb-8"><img src={originalImage || ''} className="w-full h-auto" /></div>
                            {!gpsLocation ? <button onClick={() => handleGetLocation()} className="w-full max-w-md py-5 bg-white/10 rounded-3xl text-white font-black uppercase text-[10px] tracking-widest active:scale-95">Lock Position</button> : <div className="w-full max-w-md py-5 bg-green-500/10 rounded-3xl text-green-400 font-black uppercase text-[10px] tracking-widest text-center border border-green-500/20">GPS Validated</div>}
                        </div>
                    )}
                    {currentStep === 3 && thermalImage && distressReport && (
                        <div className="space-y-10 animate-fade-in">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                                <div className="bg-white/5 p-4 rounded-[40px] border border-white/10"><AnnotatedImage src={originalImage||''} placeholder={PLACEHOLDER_ORIGINAL} issues={distressReport.issues} hoveredIssueIndex={hoveredIssueIndex} /></div>
                                <div className="bg-white/5 p-4 rounded-[40px] border border-white/10"><img src={thermalImage} className="w-full h-auto rounded-[32px] opacity-70 contrast-125"/></div>
                            </div>
                            <div className="bg-white/5 p-10 rounded-[48px] border border-white/10 shadow-2xl">
                                <h3 className="text-2xl font-black text-white uppercase tracking-tighter mb-10 flex items-center border-b border-white/5 pb-6"><Activity className="text-orange-500 mr-4" size={28}/> Metrology Analysis (Meta SAM 3.0)</h3>
                                <div className="space-y-6">
                                    {distressReport.issues.map((issue, idx) => (
                                        <div key={idx} className="p-8 bg-black/40 rounded-[32px] border border-white/5 hover:border-orange-500/20 transition-all" onMouseEnter={()=>setHoveredIssueIndex(idx)} onMouseLeave={()=>setHoveredIssueIndex(null)}>
                                            <div className="flex justify-between items-center mb-8"><h4 className="font-black text-white uppercase text-xs tracking-widest">#{idx+1} {issue.type}</h4><span className="text-[9px] font-black px-3 py-1 rounded-full border border-green-500/20 text-green-400">{(issue.confidence*100).toFixed(0)}% ACCURACY</span></div>
                                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-8">
                                                <MeasurementDisplay label="Depth" value={issue.depth} unit="mm"/>
                                                <MeasurementDisplay label="Width" value={issue.width} unit="mm"/>
                                                <MeasurementDisplay label="Length" value={issue.length} unit="m"/>
                                                <MeasurementDisplay label="Area" value={issue.area} unit="m²"/>
                                            </div>
                                        </div>
                                    ))}
                                    {distressReport.issues.length === 0 && (
                                        <div className="text-center py-20 bg-green-500/5 rounded-[32px] border border-green-500/10 border-dashed">
                                            <CheckCircle className="mx-auto text-green-500 mb-4" size={48} />
                                            <p className="text-xl font-black text-white uppercase">Structure Optimal</p>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}
                    {currentStep !== 1 && !isLoading && !measurementResult && (
                        <div className="bg-[#0c0c0c] p-8 rounded-[40px] border border-white/10 sticky bottom-4 shadow-2xl z-30">
                           <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                               <button onClick={handleAnalyse} disabled={currentStep!==2} className="w-full py-6 bg-orange-500 text-white font-black uppercase text-xs tracking-widest rounded-3xl active:scale-95 transition-all flex justify-center items-center gap-3"><Zap size={18}/> Analyze</button>
                               <button onClick={handleReset} className="w-full py-6 bg-white/5 rounded-3xl text-white/30 font-black uppercase text-[10px] tracking-widest hover:text-white transition-all active:scale-95">Clear</button>
                           </div>
                        </div>
                    )}
                </div>
              ) : <ReportsDashboard reports={reports} onDownloadPDF={handleDownloadDashboardReport} onDownloadCSV={handleDownloadCSV} onClearData={async()=>{await clearReportsFromDB(); setReports([])} } onUpdate={handleUpdateReport}/>}
          </div>
      </div>
      {isCameraOpen && <CameraCapture onCapture={handleCameraCapture} onClose={()=>setIsCameraOpen(false)} isARMode={isMeasurementMode} />}
      {isLoading && <div className="fixed inset-0 z-[200] flex flex-col items-center justify-center bg-black/90 backdrop-blur-xl"><Loader2 className="animate-spin text-orange-500 mb-6" size={80}/><p className="font-black text-white uppercase tracking-[0.4em] text-xs animate-pulse">{statusMessage}</p></div>}
    </div>
  );
};

export default App;
