import express from 'express';
import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { verifySessionAuth } from '../middleware/authSession.js';
import { reportToPdfBuffer } from '../services/reportPdf.js';
import { getReport, reportToCsv, ReportValidationError } from '../services/reportService.js';
import { writeReportXlsx } from '../services/reportXlsx.js';

const router = express.Router();

router.use(verifySessionAuth, (req, res, next) => {
    if (![1, 2, 'tecnico', 'adm', 'administrador'].includes(req.profile?.nivel_acesso)) {
        return res.status(403).json({ success: false, message: 'Acesso restrito a técnicos e administradores.' });
    }
    next();
});

router.get(['/', '/exportar.csv', '/exportar.xlsx', '/exportar.pdf'], async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const path = req.path.toLowerCase().replace(/\/$/, '');
        const modo = req.query.modo ?? 'completo';
        if (path === '/exportar.pdf' && !['resumo', 'completo'].includes(modo)) {
            throw new ReportValidationError('Selecione o modo de PDF resumo ou completo.');
        }
        const relatorio = await getReport(req.query);
        const filename = `CHIP-relatorio-${relatorio.periodo.inicio}-${relatorio.periodo.fim}`;
        const meta = { emittedBy: req.profile.nome, modo };

        if (path === '/exportar.xlsx') {
            res.attachment(`${filename}.xlsx`);
            if (req.method === 'HEAD') return res.end();
            const stream = new PassThrough();
            const delivery = pipeline(stream, res);
            try {
                await Promise.all([writeReportXlsx(relatorio, stream, meta), delivery]);
            } catch (error) {
                stream.destroy(error);
                throw error;
            }
            return;
        }
        if (path === '/exportar.pdf') {
            const pdf = await reportToPdfBuffer(relatorio, meta);
            return res.attachment(`${filename}.pdf`).send(pdf);
        }
        if (path === '/exportar.csv') {
            const csv = reportToCsv(relatorio);
            return res.attachment(`${filename}.csv`).type('text/csv; charset=utf-8').send(csv);
        }
        return res.json({ success: true, relatorio });
    } catch (error) {
        if (error instanceof ReportValidationError) return res.status(400).json({ success: false, message: error.message });
        if (error.code === 'ERR_STREAM_PREMATURE_CLOSE') return;
        console.error('Erro ao gerar relatório:', error.code || error.name);
        if (res.destroyed) return;
        if (res.headersSent) return res.destroy();
        res.removeHeader('Content-Disposition');
        return res.status(500).json({ success: false, message: 'Não foi possível gerar o relatório. Tente novamente.' });
    }
});

export default router;
