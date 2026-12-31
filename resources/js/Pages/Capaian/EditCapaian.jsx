import React, { useState, useEffect, useMemo } from 'react';
import AuthenticatedLayout from '@/Layouts/AuthenticatedLayout';
import { Head, Link, usePage } from '@inertiajs/react';
import axios from 'axios';
import SearchableSelect from '@/Components/SearchableSelect';
import { buildGroupedUnitOptions } from '@/Utils/unitHelper';

export const TW_PERIOD_LABELS = {
    TW1: 'Januari – Maret',
    TW2: 'April – Juni',
    TW3: 'Juli – September',
    TW4: 'Oktober – Desember'
};

export default function EditCapaian() {
    const user = usePage().props.auth.user;

    // List states
    const [units, setUnits] = useState([]);
    const [years, setYears] = useState([{ tahun: 2026 }]);
    const [indicators, setIndicators] = useState([]);
    const [capaianList, setCapaianList] = useState([]);
    const [loading, setLoading] = useState(true);
    const [streaming, setStreaming] = useState(false);

    const getInitialTriwulan = () => {
        if (typeof window !== 'undefined') {
            const params = new URLSearchParams(window.location.search);
            const tw = params.get('triwulan');
            if (tw && ['TW1', 'TW2', 'TW3', 'TW4'].includes(tw.toUpperCase())) {
                return tw.toUpperCase();
            }
        }
        return 'TW1';
    };

    // Form inputs
    const [selectedUnitId, setSelectedUnitId] = useState(user.fakultas_unit || '');
    const [selectedIkuId, setSelectedIkuId] = useState('');
    const [tahun, setTahun] = useState(2026);
    const [triwulan, setTriwulan] = useState(getInitialTriwulan);

    const getActiveTriwulan = () => {
        const month = new Date().getMonth() + 1;
        if (month >= 1 && month <= 3) return 'TW1';
        if (month >= 4 && month <= 6) return 'TW2';
        if (month >= 7 && month <= 9) return 'TW3';
        return 'TW4';
    };

    const activeTw = getActiveTriwulan();
    const isTriwulanActive = true; // Seluruh periode triwulan (TW1 - TW4) dibuka untuk pengisian

    const [nilaiCapaian, setNilaiCapaian] = useState('');
    const [targetCapaian, setTargetCapaian] = useState('');
    const [catatan, setCatatan] = useState('');
    const [fileUrl, setFileUrl] = useState('');
    const [driveLoading, setDriveLoading] = useState(false);
    const [formErrors, setFormErrors] = useState({});
    const [toast, setToast] = useState(null);

    const showToast = (message, type = 'error') => {
        setToast({ message, type });
        setTimeout(() => {
            setToast(null);
        }, 4500);
    };

    // Table filters & pagination
    const [filterIku, setFilterIku] = useState('');
    const [currentPage, setCurrentPage] = useState(1);

    useEffect(() => {
        // Fetch metadata
        Promise.all([
            fetch('/api/master/units').then(res => res.json()),
            fetch('/api/master/tahun').then(res => res.json())
        ])
        .then(([unitsData, yearsData]) => {
            setUnits(unitsData);
            if (yearsData.length > 0) {
                setYears(yearsData);
                setTahun(yearsData[0].tahun);
            }
            if (!selectedUnitId && unitsData.length > 0) {
                setSelectedUnitId(unitsData[0].id);
            }
        })
        .catch(err => console.error(err));
    }, []);

    // Load indicators when unit or year changes on the form
    useEffect(() => {
        if (selectedUnitId && tahun) {
            fetchIndicators(selectedUnitId, tahun);
        }
    }, [selectedUnitId, tahun]);

    // Load streamed data table whenever unit, tahun, triwulan, or table filter changes
    useEffect(() => {
        if (selectedUnitId) {
            setCurrentPage(1);
            loadStreamedCapaian();
        }
    }, [selectedUnitId, tahun, triwulan, filterIku]);

    const fetchIndicators = (unitId, yearVal) => {
        setLoading(true);
        fetch(`/api/master/iku/assigned?unit=${unitId}&tahun=${yearVal}`)
            .then(res => res.json())
            .then(data => {
                const formatted = data.map(iku => {
                    const ikuName = iku.iku ? iku.iku.trim() : '';
                    const isIku1 = Boolean(ikuName && (
                        ikuName === 'IKU 1' || 
                        /^IKU 1\s*-/i.test(ikuName) || 
                        /^Sub IKU 1/i.test(ikuName)
                    ));
                    return {
                        ...iku,
                        id: iku.id,
                        label: `${iku.iku} - ${iku.kategori || iku.full_kategori}`,
                        disabled: isIku1
                    };
                });
                setIndicators(formatted);
                setSelectedIkuId('');
                resetFormFields();
                setLoading(false);
            })
            .catch(err => {
                console.error(err);
                setLoading(false);
            });
    };

    const loadStreamedCapaian = () => {
        setStreaming(true);
        setCapaianList([]);

        const params = new URLSearchParams();
        params.append('unit', selectedUnitId);
        params.append('tahun', tahun);
        params.append('triwulan', triwulan);
        if (filterIku) params.append('iku', filterIku);

        const source = new EventSource(`/api/capaian/stream?${params.toString()}`);
        let tempRows = [];

        source.addEventListener('row', (event) => {
            const row = JSON.parse(event.data);
            tempRows.push(row);
            setCapaianList([...tempRows]);
            
            // If the row matches the currently selected IKU, pre-load form inputs
            if (originalSelectedIkuIdRef.current && Number(row.id_indikator) === Number(originalSelectedIkuIdRef.current)) {
                setNilaiCapaian(row.nilai_capaian);
                setCatatan(row.catatan || '');
                setFileUrl(row.file_url || '');
                if (!row.file_url) {
                    fetchDriveLink(selectedUnitId, tahun, triwulan, row.id_indikator);
                }
            }
        });

        source.addEventListener('end', () => {
            source.close();
            setStreaming(false);
        });

        source.onerror = () => {
            source.close();
            setStreaming(false);
        };
    };

    // Ref container to access selected Iku in EventSource callback without stale closures
    const originalSelectedIkuIdRef = React.useRef(selectedIkuId);
    useEffect(() => {
        originalSelectedIkuIdRef.current = selectedIkuId;
    }, [selectedIkuId]);

    const fetchDriveLink = (unitId, yr, tw, ikuId) => {
        const effUnit = unitId || user.fakultas_unit;
        if (!effUnit || !ikuId) return;
        setDriveLoading(true);
        fetch(`/api/capaian/drive-link?unit=${effUnit}&tahun=${yr}&triwulan=${tw}&id_indikator=${ikuId}`)
            .then(res => res.json())
            .then(data => {
                if (data.drive_url) {
                    setFileUrl(data.drive_url);
                }
            })
            .catch(err => console.error(err))
            .finally(() => {
                setDriveLoading(false);
            });
    };

    const loadExistingRecord = (ikuId, capList, ikuList) => {
        if (!ikuId) {
            resetFormFields();
            return;
        }
        const found = capList.find(c => Number(c.id_indikator) === Number(ikuId));
        const activeIku = ikuList.find(i => Number(i.id) === Number(ikuId));

        if (found) {
            setNilaiCapaian(found.nilai_capaian);
            setCatatan(found.catatan || '');
            setFileUrl(found.file_url || '');
            setTargetCapaian(activeIku ? activeIku.target : '');
            fetchDriveLink(selectedUnitId, tahun, triwulan, ikuId);
        } else {
            setNilaiCapaian('');
            setCatatan('');
            setTargetCapaian(activeIku ? activeIku.target : '');
            fetchDriveLink(selectedUnitId, tahun, triwulan, ikuId);
        }
    };

    const resetFormFields = () => {
        setNilaiCapaian('');
        setCatatan('');
        setFileUrl('');
        setDriveLoading(false);
        setTargetCapaian('');
        setFormErrors({});
    };

    const handleIkuSelect = (id) => {
        setFormErrors({});
        setSelectedIkuId(id);
        if (id) {
            loadExistingRecord(id, capaianList, indicators);
        } else {
            resetFormFields();
        }
    };

    const handleEditFromTable = (item) => {
        setFormErrors({});
        setSelectedIkuId(item.id_indikator);
        setNilaiCapaian(item.nilai_capaian === '-' ? '' : (item.nilai_capaian || ''));
        setCatatan(item.catatan || '');
        setFileUrl(item.file_url || '');
        
        const actIku = indicators.find(i => Number(i.id) === Number(item.id_indikator));
        setTargetCapaian(actIku ? actIku.target : '');

        fetchDriveLink(selectedUnitId, tahun, triwulan, item.id_indikator);
    };

    const handleSave = (e) => {
        e.preventDefault();
        setFormErrors({});

        if (!selectedIkuId) {
            showToast('Silakan pilih Indikator Kinerja Utama terlebih dahulu.', 'warning');
            return;
        }

        const payload = {
            id_indikator: selectedIkuId,
            fakultas_unit: selectedUnitId,
            tahun: tahun,
            triwulan: triwulan,
            nilai_capaian: nilaiCapaian || '0',
            catatan: catatan,
            file_url: fileUrl
        };

        axios.post('/api/capaian', payload)
        .then(res => {
            if (res.data.error) {
                showToast(res.data.error, 'error');
                return;
            }
            showToast('Capaian berhasil disimpan sebagai Draft!', 'success');
            setFormErrors({});
            loadStreamedCapaian();
        })
        .catch(err => {
            console.error('Save error:', err);
            if (err.response && err.response.data && err.response.data.errors) {
                setFormErrors(err.response.data.errors);
            }
            showToast('gagal simpan karena data tidak lengkap', 'error');
        });
    };

    const handleSubmitForVerification = (id) => {
        if (!confirm('Apakah Anda yakin ingin mengajukan capaian ini untuk verifikasi? Setelah diajukan data tidak dapat diedit.')) {
            return;
        }

        axios.post(`/api/capaian/${id}/submit`)
        .then(() => {
            showToast('Capaian berhasil diajukan!', 'success');
            loadStreamedCapaian();
        })
        .catch(err => {
            console.error(err);
            showToast('Gagal mengajukan capaian.', 'error');
        });
    };

    const selectedIku = indicators.find(i => Number(i.id) === Number(selectedIkuId));

    const getStatusBadgeColor = (status) => {
        switch (status) {
            case 'DISAHKAN': return 'bg-green-100 text-green-700';
            case 'DIVERIFIKASI': return 'bg-blue-100 text-blue-700';
            case 'DIAJUKAN': return 'bg-orange-100 text-orange-700';
            case 'DRAFT': return 'bg-[#d6e3ff] text-[#00468a]';
            case 'DITOLAK': return 'bg-red-100 text-red-700';
            case 'BELUM DIISI': return 'bg-gray-100 text-gray-500 border border-gray-200';
            default: return 'bg-gray-100 text-gray-500';
        }
    };

    const activeIndicator = indicators.find(i => Number(i.id) === Number(selectedIkuId));
    const activeSatuan = activeIndicator ? activeIndicator.satuan : '%';

    // Map assigned indicators to capaian list to strictly adhere to assigned indicators & pagination count
    const mappedCapaianList = useMemo(() => {
        if (!indicators || indicators.length === 0) return [];
        return indicators.map(ind => {
            const found = capaianList.find(c => Number(c.id_indikator) === Number(ind.id));
            if (found) {
                return {
                    ...found,
                    iku: found.iku || ind.iku,
                    kategori: found.kategori || ind.kategori,
                    full_kategori: found.full_kategori || ind.full_kategori || `${ind.iku} - ${ind.kategori}`,
                    satuan: found.satuan || ind.satuan || '%'
                };
            }
            return {
                id: `pt_${ind.id}`,
                id_indikator: ind.id,
                fakultas_unit: selectedUnitId,
                tahun: tahun,
                triwulan: triwulan,
                nilai_capaian: '-',
                catatan: '',
                file_url: null,
                status_validasi: 'BELUM DIISI',
                iku: ind.iku,
                kategori: ind.kategori,
                full_kategori: ind.full_kategori || `${ind.iku} - ${ind.kategori}`,
                satuan: ind.satuan || '%'
            };
        });
    }, [indicators, capaianList, selectedUnitId, tahun, triwulan]);

    // Apply search filter
    const filteredCapaianList = useMemo(() => {
        if (!filterIku.trim()) return mappedCapaianList;
        const q = filterIku.toLowerCase();
        return mappedCapaianList.filter(item => 
            (item.iku && item.iku.toLowerCase().includes(q)) ||
            (item.kategori && item.kategori.toLowerCase().includes(q)) ||
            (item.full_kategori && item.full_kategori.toLowerCase().includes(q))
        );
    }, [mappedCapaianList, filterIku]);

    // Pagination calculations (Limit 10 per page)
    const totalItems = filteredCapaianList.length;
    const totalPages = Math.ceil(totalItems / 10) || 1;
    const safeCurrentPage = Math.min(Math.max(currentPage, 1), totalPages);
    const startIndex = (safeCurrentPage - 1) * 10;
    const endIndex = Math.min(startIndex + 10, totalItems);
    const currentCapaianList = filteredCapaianList.slice(startIndex, endIndex);

    const handleExportXlsx = () => {
        if (filteredCapaianList.length === 0) {
            showToast('Tidak ada data capaian untuk diexport.', 'warning');
            return;
        }

        let csvContent = "data:text/csv;charset=utf-8,\uFEFF";
        csvContent += "Kode IKU;Nama Indikator;Tahun;Triwulan;Capaian;Satuan;Catatan;File Bukti;Status Validasi\n";

        filteredCapaianList.forEach(item => {
            const kode = `"${(item.iku || item.raw_kode || '').replace(/"/g, '""')}"`;
            const nama = `"${(item.kategori || item.full_kategori || '').replace(/"/g, '""')}"`;
            const yr = `"${item.tahun || tahun}"`;
            const tw = `"${item.triwulan || triwulan}"`;
            const cap = `"${item.nilai_capaian !== '-' ? (item.nilai_capaian || '') : ''}"`;
            const satuan = `"${(item.satuan || '%').replace(/"/g, '""')}"`;
            const note = `"${(item.catatan || '').replace(/"/g, '""')}"`;
            const file = `"${(item.file_url || '').replace(/"/g, '""')}"`;
            const status = `"${(item.status_validasi || 'BELUM DIISI').replace(/"/g, '""')}"`;

            csvContent += `${kode};${nama};${yr};${tw};${cap};${satuan};${note};${file};${status}\n`;
        });

        const encodedUri = encodeURI(csvContent);
        const link = document.createElement("a");
        link.setAttribute("href", encodedUri);
        link.setAttribute("download", `Capaian_IKU_${triwulan}_${tahun}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };
    return (
        <AuthenticatedLayout pageTitle={`Isi Capaian Kinerja`}>
            <Head title={`Isi Capaian Kinerja - IKU Portal`} />

            <div className="absolute right-8 top-3 flex items-center gap-3 z-50">
                <Link href={route('reporting')} className="bg-[#005bb1] text-white px-5 py-2.5 rounded-lg text-xs font-bold hover:bg-[#0073dd] transition-all uppercase tracking-wider">
                    Kembali Ke Siklus
                </Link>
            </div>

            <div className="space-y-6">
                <div>
                    <h2 className="text-xl font-bold text-[#181c23]">Input Capaian Kinerja Unit</h2>
                    <p className="text-sm text-[#535f71]">Masukkan realisasi nilai capaian per indikator untuk periode triwulan terpilih.</p>
                </div>

                {!isTriwulanActive && (
                    <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex items-center gap-3 text-amber-900 text-xs font-bold shadow-sm">
                        <span className="material-symbols-outlined text-amber-600 text-xl flex-shrink-0">lock</span>
                        <span>Periode pengisian <span className="underline font-black">{triwulan}</span> telah ditutup. Pengisian dan pengajuan hanya dapat dilakukan pada periode aktif (<span className="font-extrabold text-[#005bb1]">{activeTw}</span>).</span>
                    </div>
                )}

                {/* Form Input Card */}
                <div className="bg-white rounded-2xl border border-[#c0c6d6]/20 shadow-sm overflow-hidden">
                    <div className="px-8 py-5 bg-[#ebedf8]/40 border-b border-[#c0c6d6]/20">
                        <h2 className="text-sm font-extrabold text-[#005bb1] uppercase tracking-wider">Form Input Capaian IKU Triwulanan</h2>
                    </div>

                    <form onSubmit={handleSave} className="p-8 space-y-6">
                        {Object.keys(formErrors).length > 0 && (
                            <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-xs text-red-700 space-y-2">
                                <div className="font-bold flex items-center gap-1.5 text-red-800">
                                    <span className="material-symbols-outlined text-[18px]">error</span>
                                    <span>Gagal Menyimpan Capaian. Periksa Kesalahan Berikut:</span>
                                </div>
                                <ul className="list-disc list-inside space-y-0.5 pl-1">
                                    {Object.entries(formErrors).map(([field, msgs]) => (
                                        <li key={field}>
                                            <strong className="capitalize">{field.replace('_', ' ')}:</strong>{' '}
                                            <span>{Array.isArray(msgs) ? msgs.join(', ') : msgs}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                            {/* Unit Pelapor */}
                            <div className="space-y-1">
                                <label className="text-[11px] font-bold text-[#535f71] uppercase tracking-wider block">Unit Pelapor</label>
                                <SearchableSelect 
                                    options={buildGroupedUnitOptions(units, '-- Pilih Unit Pelapor --')}
                                    value={selectedUnitId}
                                    onChange={(val) => {
                                        setSelectedUnitId(val);
                                        if (selectedIkuId) {
                                            fetchDriveLink(val, tahun, triwulan, selectedIkuId);
                                        }
                                    }}
                                    disabled={!['ADMIN', 'FAKULTAS', 'LPM'].includes(user.role)}
                                    placeholder="-- Pilih Unit Pelapor --"
                                    searchPlaceholder="Cari Unit (Fakultas, Prodi + Jenjang, Unit)..."
                                />
                            </div>

                            {/* IKU */}
                            <div className="space-y-1">
                                <label className="text-[11px] font-bold text-[#535f71] uppercase tracking-wider block">Indikator Kinerja Utama (IKU)</label>
                                <SearchableSelect 
                                    options={indicators}
                                    value={selectedIkuId}
                                    onChange={handleIkuSelect}
                                    placeholder="-- Pilih Indikator Kinerja Utama --"
                                    searchPlaceholder="Cari Indikator..."
                                />
                                {formErrors.id_indikator && (
                                    <p className="text-[11px] font-bold text-red-600 mt-1 flex items-center gap-1">
                                        <span className="material-symbols-outlined text-[14px]">warning</span>
                                        {Array.isArray(formErrors.id_indikator) ? formErrors.id_indikator.join(', ') : formErrors.id_indikator}
                                    </p>
                                )}
                            </div>

                            {/* Tahun */}
                            <div className="space-y-1">
                                <label className="text-[11px] font-bold text-[#535f71] uppercase tracking-wider block">Tahun</label>
                                <SearchableSelect 
                                    options={years.map(y => ({ id: y.tahun, label: String(y.tahun) }))}
                                    value={tahun}
                                    onChange={(val) => {
                                        const yr = Number(val);
                                        setTahun(yr);
                                        if (selectedIkuId) {
                                            fetchDriveLink(selectedUnitId, yr, triwulan, selectedIkuId);
                                        }
                                    }}
                                    placeholder="-- Pilih Tahun --"
                                    searchPlaceholder="Cari Tahun..."
                                />
                            </div>

                            {/* Triwulan */}
                            <div className="space-y-1">
                                <label className="text-[11px] font-bold text-[#535f71] uppercase tracking-wider block">Triwulan</label>
                                <SearchableSelect 
                                    options={['TW1', 'TW2', 'TW3', 'TW4'].map(t => ({ id: t, label: `${t} (${TW_PERIOD_LABELS[t]})` }))}
                                    value={triwulan}
                                    onChange={(val) => {
                                        setTriwulan(val);
                                        if (selectedIkuId) {
                                            fetchDriveLink(selectedUnitId, tahun, val, selectedIkuId);
                                        }
                                    }}
                                    placeholder="-- Pilih Triwulan --"
                                    searchPlaceholder="Cari Triwulan..."
                                />
                            </div>

                            {/* Realisasi Capaian */}
                            <div className="space-y-1">
                                <label className="text-[11px] font-bold text-[#535f71] uppercase tracking-wider block">Realisasi Capaian ({selectedIku?.satuan || '%'})</label>
                                <input 
                                    type="number" 
                                    step="0.01"
                                    value={nilaiCapaian}
                                    disabled={!isTriwulanActive}
                                    onChange={(e) => setNilaiCapaian(e.target.value)}
                                    required
                                    className="w-full bg-white border border-[#c0c6d6] rounded-xl px-4 py-2.5 text-xs outline-none focus:ring-1 focus:ring-[#005bb1] disabled:bg-gray-100 disabled:cursor-not-allowed"
                                />
                                {formErrors.nilai_capaian && (
                                    <p className="text-[11px] font-bold text-red-600 mt-1 flex items-center gap-1">
                                        <span className="material-symbols-outlined text-[14px]">warning</span>
                                        {Array.isArray(formErrors.nilai_capaian) ? formErrors.nilai_capaian.join(', ') : formErrors.nilai_capaian}
                                    </p>
                                )}
                            </div>

                            {/* Target Capaian */}
                            <div className="space-y-1">
                                <label className="text-[11px] font-bold text-[#535f71] uppercase tracking-wider block">Target Capaian ({selectedIku?.satuan || '%'})</label>
                                <input 
                                    type="text" 
                                    value={targetCapaian}
                                    disabled
                                    className="w-full bg-[#f1f3fe] border border-[#c0c6d6]/60 rounded-xl px-4 py-2.5 text-xs font-bold text-[#005bb1] outline-none"
                                />
                            </div>
                        </div>

                        {/* Catatan */}
                        <div className="space-y-1">
                            <label className="text-[11px] font-bold text-[#535f71] uppercase tracking-wider block">Catatan / Penjelasan Data</label>
                            <textarea 
                                value={catatan}
                                onChange={(e) => setCatatan(e.target.value)}
                                disabled={!isTriwulanActive}
                                placeholder="Contoh: rincian sumber data, metode penghitungan, dsb."
                                className="w-full bg-white border border-[#c0c6d6] rounded-xl p-4 text-xs h-28 resize-none outline-none focus:ring-1 focus:ring-[#005bb1] disabled:bg-gray-100 disabled:cursor-not-allowed"
                            />
                            {formErrors.catatan && (
                                <p className="text-[11px] font-bold text-red-600 mt-1 flex items-center gap-1">
                                    <span className="material-symbols-outlined text-[14px]">warning</span>
                                    {Array.isArray(formErrors.catatan) ? formErrors.catatan.join(', ') : formErrors.catatan}
                                </p>
                            )}
                        </div>

                        {/* Link Bukti Dukung */}
                        <div className="space-y-1">
                            <div className="flex items-center justify-between">
                                <label className="text-[11px] font-bold text-[#535f71] uppercase tracking-wider block">Link Bukti Dukung (Google Drive Unit)</label>
                                {driveLoading ? (
                                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#005bb1] bg-[#005bb1]/10 px-2.5 py-1 rounded-md animate-pulse">
                                        <span className="material-symbols-outlined text-[14px] animate-spin">progress_activity</span>
                                        <span>Memuat link Drive...</span>
                                    </span>
                                ) : fileUrl ? (
                                    <a 
                                        href={fileUrl} 
                                        target="_blank" 
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#005bb1] hover:underline bg-[#005bb1]/10 px-2.5 py-1 rounded-md transition-colors"
                                    >
                                        <span className="material-symbols-outlined text-[14px]">folder_open</span>
                                        <span>Buka Folder Google Drive Unit</span>
                                    </a>
                                ) : null}
                            </div>
                            <div className="relative">
                                <input 
                                    type="text" 
                                    value={driveLoading ? 'Memuat link folder Google Drive...' : fileUrl}
                                    readOnly={true}
                                    placeholder="Link folder otomatis terisi dari Google Drive"
                                    className={`w-full bg-gray-100 border border-[#c0c6d6] rounded-xl px-4 py-2.5 text-xs font-semibold ${
                                        driveLoading ? 'text-gray-400 italic' : 'text-[#005bb1]'
                                    } outline-none cursor-not-allowed select-all pr-10`}
                                />
                                {driveLoading && (
                                    <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center pointer-events-none">
                                        <span className="material-symbols-outlined text-[18px] text-[#005bb1] animate-spin">progress_activity</span>
                                    </div>
                                )}
                            </div>
                            {formErrors.file_url && (
                                <p className="text-[11px] font-bold text-red-600 mt-1 flex items-center gap-1">
                                    <span className="material-symbols-outlined text-[14px]">warning</span>
                                    {Array.isArray(formErrors.file_url) ? formErrors.file_url.join(', ') : formErrors.file_url}
                                </p>
                            )}
                        </div>

                        {/* Bottom Metadata Summary Panel */}
                        {selectedIku && (
                            <div className="bg-[#f9f9ff] border border-[#c0c6d6]/20 rounded-xl p-4 text-[11px] text-[#535f71] space-y-1.5">
                                <div><strong className="text-[#181c23]">Formula:</strong> {selectedIku.formula_text || '-'}</div>
                                <div><strong className="text-[#181c23]">Satuan:</strong> {selectedIku.satuan}</div>
                                <div><strong className="text-[#181c23]">Sumber data:</strong> {selectedIku.sumber_data || '-'}</div>

                                {selectedIku.file_berkas && (
                                    <div className="pt-1 flex flex-wrap items-center gap-2">
                                        <strong className="text-[#181c23]">Berkas / Pedoman:</strong>
                                        <a 
                                            href={selectedIku.file_berkas} 
                                            target="_blank" 
                                            rel="noopener noreferrer"
                                            className="inline-flex items-center gap-1.5 text-[#005bb1] font-bold hover:underline bg-[#005bb1]/10 border border-[#005bb1]/20 px-2.5 py-1 rounded-md text-[11px] transition-colors hover:bg-[#005bb1]/20"
                                            title="Buka / Unduh Berkas Indikator"
                                        >
                                            <span className="material-symbols-outlined text-[15px]">description</span>
                                            <span>{selectedIku.file_berkas.split('/').pop().replace(/^\d+_/, '') || 'Unduh Berkas'}</span>
                                            <span className="material-symbols-outlined text-[13px]">open_in_new</span>
                                        </a>
                                    </div>
                                )}

                                {(selectedIku.file_justifikasi || selectedIku.catatan_justifikasi) && (
                                    <div className="pt-2 border-t border-[#c0c6d6]/20 mt-2 flex flex-col items-start gap-2.5">
                                        <strong className="text-[#005bb1] font-bold">Justifikasi Target:</strong>
                                        {selectedIku.catatan_justifikasi && (
                                            <span className="italic text-[#181c23]">"{selectedIku.catatan_justifikasi}"</span>
                                        )}
                                        {selectedIku.file_justifikasi && (
                                            <a 
                                                href={selectedIku.file_justifikasi} 
                                                target="_blank" 
                                                rel="noopener noreferrer"
                                                className="inline-flex items-center gap-1 text-[#005bb1] font-bold hover:underline bg-[#005bb1]/10 px-2.5 py-1 rounded-md text-[10px] transition-colors"
                                            >
                                                <span className="material-symbols-outlined text-[14px]">description</span>
                                                Unduh File Justifikasi Target
                                            </a>
                                        )}
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="flex justify-end gap-3 pt-4 border-t border-[#c0c6d6]/10">
                            <button 
                                type="submit"
                                disabled={!isTriwulanActive}
                                className="bg-[#005bb1] text-white px-6 py-2.5 rounded-lg text-xs font-bold hover:bg-[#0073dd] shadow-sm uppercase tracking-wider disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                Simpan sebagai Draft
                            </button>
                        </div>
                    </form>
                </div>

                {/* Submissions List Card (Always Below Form, Full Width) */}
                <div className="bg-white rounded-2xl border border-[#c0c6d6]/20 shadow-sm overflow-hidden p-6 space-y-4">
                    <div className="flex justify-between items-center">
                        <div>
                            <h3 className="text-sm font-bold text-[#181c23]">Daftar Capaian yang Telah Diinput</h3>
                            <p className="text-[11px] text-[#717785] mt-0.5">Daftar entri laporan untuk Triwulan {triwulan} ({TW_PERIOD_LABELS[triwulan] || ''}) - {tahun}.</p>
                        </div>
                        <div className="flex items-center gap-3">
                            <input 
                                type="text"
                                value={filterIku}
                                onChange={(e) => setFilterIku(e.target.value)}
                                placeholder="Cari IKU..."
                                className="bg-white border border-[#c0c6d6]/30 rounded-lg px-3 py-1.5 text-xs outline-none focus:ring-1 focus:ring-[#005bb1] w-48"
                            />

                            <button 
                                onClick={handleExportXlsx}
                                className="flex items-center gap-1.5 bg-[#005bb1] text-white px-3.5 py-1.5 rounded-xl text-xs font-bold hover:bg-[#0073dd] transition-all shadow-sm"
                            >
                                <span className="material-symbols-outlined text-[16px]">download</span>
                                Export XLSX
                            </button>

                            {streaming && (
                                <span className="text-[9px] text-[#005bb1] bg-[#005bb1]/10 px-2 py-0.5 rounded animate-pulse font-bold">
                                    Streaming...
                                </span>
                            )}
                        </div>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                            <thead>
                                <tr className="border-b border-[#c0c6d6]/25 bg-[#f1f3fe]/40 text-[#717785] font-bold uppercase tracking-wider">
                                    <th className="p-3">IKU</th>
                                    <th className="p-3">Indikator</th>
                                    <th className="p-3 text-center">Capaian</th>
                                    <th className="p-3 text-center">Bukti Dukung</th>
                                    <th className="p-3 text-center">Status</th>
                                    <th className="p-3 text-center">Aksi</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-[#c0c6d6]/10">
                                {totalItems === 0 ? (
                                    <tr>
                                        <td colSpan="6" className="p-4 text-center text-[#717785] italic">
                                            {loading || streaming ? 'Memuat data capaian...' : 'Belum ada indikator yang ditugaskan atau diinput pada triwulan ini.'}
                                        </td>
                                    </tr>
                                ) : (
                                    currentCapaianList.map(c => (
                                        <tr key={c.id} className="hover:bg-[#f9f9ff]">
                                            <td className="p-3 font-bold text-[#005bb1]">{c.iku || '-'}</td>
                                            <td className="p-3 font-semibold text-[#181c23]">{c.kategori || c.full_kategori || 'Indikator tidak diketahui'}</td>
                                            <td className="p-3 text-center font-bold text-[#181c23]">
                                                {c.status_validasi === 'BELUM DIISI' || c.nilai_capaian === '-' ? '-' : `${c.nilai_capaian} ${c.satuan || '%'}`}
                                            </td>
                                            <td className="p-3 text-center">
                                                {c.file_url ? (
                                                    <a 
                                                        href={c.file_url} 
                                                        target="_blank" 
                                                        rel="noopener noreferrer"
                                                        className="text-[#005bb1] hover:text-[#0073dd] inline-flex items-center gap-1 font-bold underline transition-colors"
                                                    >
                                                        <span className="material-symbols-outlined text-[14px]">link</span>
                                                        Buka Bukti
                                                    </a>
                                                ) : (
                                                    <span className="text-[#717785] italic">Tidak ada</span>
                                                )}
                                            </td>
                                            <td className="p-3 text-center">
                                                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${getStatusBadgeColor(c.status_validasi)}`}>
                                                    {c.status_validasi}
                                                </span>
                                            </td>
                                            <td className="p-3 text-center">
                                                {isTriwulanActive ? (
                                                    <div className="flex justify-center gap-2">
                                                        <button 
                                                            onClick={() => handleEditFromTable(c)}
                                                            // disabled={['DIAJUKAN', 'DIVERIFIKASI', 'DISAHKAN'].includes(c.status_validasi)}
                                                            className="bg-[#ebedf8] text-[#005bb1] px-3 py-1 rounded text-[10px] font-bold hover:bg-[#d6e3ff] transition-all disabled:opacity-50 disabled:cursor-not-allowed uppercase"
                                                        >
                                                            {c.status_validasi === 'BELUM DIISI' ? 'Input' : 'Edit'}
                                                        </button>
                                                        {c.status_validasi === 'DRAFT' && (
                                                            <button 
                                                                onClick={() => handleSubmitForVerification(c.id)}
                                                                className="bg-[#005bb1] text-white px-3 py-1 rounded text-[10px] font-bold hover:bg-[#0073dd] transition-all uppercase"
                                                            >
                                                                Ajukan
                                                            </button>
                                                        )}
                                                    </div>
                                                ) : (
                                                    <span className="text-[10px] text-[#717785] italic font-bold">Terkunci</span>
                                                )}
                                            </td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>

                    {/* Pagination Footer Controls */}
                    {totalItems > 0 && (
                        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-4 border-t border-[#c0c6d6]/20">
                            <div className="text-[#535f71] text-xs font-semibold">
                                Menampilkan <span className="font-bold text-[#181c23]">{startIndex + 1}</span> sampai <span className="font-bold text-[#181c23]">{endIndex}</span> dari <span className="font-bold text-[#181c23]">{totalItems}</span> data
                            </div>

                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                                    disabled={safeCurrentPage <= 1}
                                    className={`flex items-center gap-1 px-3.5 py-1.5 rounded-xl border text-xs font-bold transition-all ${
                                        safeCurrentPage <= 1 
                                            ? 'border-gray-200 text-gray-400 bg-gray-50 cursor-not-allowed' 
                                            : 'border-[#c0c6d6] text-[#181c23] bg-white hover:bg-[#f1f3fe] hover:border-[#005bb1] cursor-pointer shadow-2xs'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-[16px]">chevron_left</span>
                                    Previous
                                </button>

                                <span className="text-xs font-extrabold text-[#005bb1] bg-[#ebedf8] px-3.5 py-1.5 rounded-xl">
                                    {safeCurrentPage} / {totalPages}
                                </span>

                                <button
                                    type="button"
                                    onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                                    disabled={safeCurrentPage >= totalPages}
                                    className={`flex items-center gap-1 px-3.5 py-1.5 rounded-xl border text-xs font-bold transition-all ${
                                        safeCurrentPage >= totalPages 
                                            ? 'border-gray-200 text-gray-400 bg-gray-50 cursor-not-allowed' 
                                            : 'border-[#c0c6d6] text-[#181c23] bg-white hover:bg-[#f1f3fe] hover:border-[#005bb1] cursor-pointer shadow-2xs'
                                    }`}
                                >
                                    Next
                                    <span className="material-symbols-outlined text-[16px]">chevron_right</span>
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Toast Notification Floating Card */}
            {toast && (
                <div className={`fixed bottom-6 right-6 z-50 flex items-center gap-3 px-5 py-3.5 rounded-2xl shadow-xl transition-all ${
                    toast.type === 'error' 
                        ? 'bg-[#ba1a1a] text-white border border-red-700' 
                        : toast.type === 'success'
                            ? 'bg-[#10b981] text-white border border-emerald-600'
                            : 'bg-[#f59e0b] text-white border border-amber-600'
                }`}>
                    <span className="material-symbols-outlined text-xl">
                        {toast.type === 'error' ? 'error' : toast.type === 'success' ? 'check_circle' : 'warning'}
                    </span>
                    <span className="text-xs font-bold">{toast.message}</span>
                    <button 
                        type="button"
                        onClick={() => setToast(null)}
                        className="ml-2 hover:opacity-75 cursor-pointer text-white flex items-center justify-center"
                    >
                        <span className="material-symbols-outlined text-base">close</span>
                    </button>
                </div>
            )}
        </AuthenticatedLayout>
    );
}
