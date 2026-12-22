<?php

namespace Tests\Feature;

use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Schema;
use Illuminate\Database\Schema\Blueprint;
use Tests\TestCase;

class SyncSimakIku1CommandTest extends TestCase
{
    use RefreshDatabase;

    public function test_syncs_iku1_indicators_directly_without_penugasan_target_scoped_by_jenjang(): void
    {
        // Route simak connection to an in-memory sqlite DB with minimal SIMAK tables and MySQL DATEDIFF shim
        config(['database.connections.simak' => config('database.connections.sqlite')]);
        DB::purge('simak');
        DB::connection('simak')->getPdo()->sqliteCreateFunction('DATEDIFF', function ($a, $b) {
            if (!$a || !$b) return null;
            return (int)((strtotime($a) - strtotime($b)) / 86400);
        }, 2);

        Schema::connection('simak')->create('t_mahasiswa_status', function (Blueprint $table) {
            $table->string('NIM');
            $table->string('kode_fak');
            $table->string('kode_prodi')->nullable();
            $table->string('tahun_id');
        });
        Schema::connection('simak')->create('m_mahasiswa', function (Blueprint $table) {
            $table->string('NIM');
            $table->string('kode_fak');
            $table->string('kode_prodi')->nullable();
            $table->string('status_mhs')->nullable();
            $table->date('tanggal_masuk')->nullable();
        });
        Schema::connection('simak')->create('t_mahasiswa_status_lulus_do', function (Blueprint $table) {
            $table->string('NIM');
            $table->string('kode_fak');
            $table->string('kode_prodi')->nullable();
            $table->string('status');
            $table->string('tahun_id');
            $table->date('tanggal_lulus')->nullable();
        });

        $testYear = 2099;
        DB::table('master_tahun')->insert(['tahun' => $testYear, 'created_at' => now(), 'updated_at' => now()]);
        $konteksId = DB::table('master_konteks')->insertGetId(['nama' => 'Mutu Lulusan', 'created_at' => now(), 'updated_at' => now()]);

        // Indicators: IKU 1 (all prodis), IKU 1 - c (D3), IKU 1 - e (S1), Sub IKU 1.1 (all prodis), and IKU 2 (ignored)
        DB::table('master_indikator')->insert([
            ['id' => 1, 'id_konteks' => $konteksId, 'iku' => 'IKU 1', 'kategori' => 'AEE PT', 'satuan' => '%', 'jenis_iku' => 'WAJIB'],
            ['id' => 4, 'id_konteks' => $konteksId, 'iku' => 'IKU 1 - c', 'kategori' => 'D3', 'satuan' => '%', 'jenis_iku' => 'WAJIB'],
            ['id' => 6, 'id_konteks' => $konteksId, 'iku' => 'IKU 1 - e', 'kategori' => 'S1', 'satuan' => '%', 'jenis_iku' => 'WAJIB'],
            ['id' => 10, 'id_konteks' => $konteksId, 'iku' => 'Sub IKU 1.1', 'kategori' => 'Pascasarjana', 'satuan' => '%', 'jenis_iku' => 'WAJIB'],
            ['id' => 14, 'id_konteks' => $konteksId, 'iku' => 'IKU 2', 'kategori' => 'Bukan IKU 1', 'satuan' => '%', 'jenis_iku' => 'WAJIB'],
        ]);

        DB::table('m_fakultas')->insert([
            ['kode_fakultas' => '06', 'nama_fakultas' => 'MIPA'],
            ['kode_fakultas' => '08', 'nama_fakultas' => 'VOKASI'],
        ]);

        DB::table('m_program_studi')->insert([
            ['kode_prodi' => '55201', 'kode_fak' => '06', 'kode_jenjang' => 'C', 'nama_prodi' => 'ILMU KOMPUTER'],
            ['kode_prodi' => '57401', 'kode_fak' => '08', 'kode_jenjang' => 'E', 'nama_prodi' => 'MANAJEMEN INFORMATIKA'],
            ['kode_prodi' => '55202', 'kode_fak' => '06', 'kode_jenjang' => 'C', 'nama_prodi' => 'NONAKTIF PRODI'],
        ]);

        // Units: S1 active (25), D3 active (37), S1 inactive (38), Faculty standalone (106), Non-prodi unit BPSI (41)
        DB::table('sijamu_fakultas_unit')->insert([
            ['id' => 25, 'kode_fakultas' => '06', 'kode_prodi' => '55201', 'nama' => null, 'standalone' => 0, 'is_active' => 1],
            ['id' => 37, 'kode_fakultas' => '08', 'kode_prodi' => '57401', 'nama' => null, 'standalone' => 0, 'is_active' => 1],
            ['id' => 38, 'kode_fakultas' => '06', 'kode_prodi' => '55202', 'nama' => null, 'standalone' => 0, 'is_active' => 0],
            ['id' => 106, 'kode_fakultas' => '06', 'kode_prodi' => null, 'nama' => null, 'standalone' => 1, 'is_active' => 1],
            ['id' => 41, 'kode_fakultas' => 'U1', 'kode_prodi' => null, 'nama' => 'BPSI', 'standalone' => 0, 'is_active' => 1],
        ]);

        // Deliberately ZERO rows in penugasan_target
        $this->assertSame(0, DB::table('penugasan_target')->count());

        try {
            $this->artisan('iku:sync-simak-iku1', [
                '--tahun' => $testYear,
                '--skip-drive' => true,
            ])->assertExitCode(0);

            $pairs = DB::table('template_capaian')
                ->where('tahun', $testYear)
                ->where('triwulan', 'TW1')
                ->select('id_indikator', 'fakultas_unit')
                ->orderBy('id_indikator')
                ->orderBy('fakultas_unit')
                ->get()
                ->map(fn ($r) => "{$r->id_indikator}:{$r->fakultas_unit}")
                ->toArray();

            // IKU 1 (1) -> both active prodis (25, 37)
            // IKU 1 - c (4, D3) -> only D3 prodi (37)
            // IKU 1 - e (6, S1) -> only S1 prodi (25)
            // Sub IKU 1.1 (10) -> both active prodis (25, 37)
            // Inactive prodi (38), Faculty (106), BPSI (41), and IKU 2 (14) are excluded
            $this->assertSame(['1:25', '1:37', '4:37', '6:25', '10:25', '10:37'], $pairs);
        } finally {
            File::deleteDirectory(storage_path("app/temp/{$testYear}"));
        }
    }
}
