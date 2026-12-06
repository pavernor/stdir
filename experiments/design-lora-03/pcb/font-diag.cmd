@echo off
rem Usage: font-diag.cmd <page dir under E:\opencode-riset\OpenCode> [display] [body]
call E:\opencode-riset\env.cmd
cd /d %R%\OpenCode
node experiments\design-lora-03\pcb\font-diag.mjs %*
