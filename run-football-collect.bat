@echo off
rem Daily prediction collector. Output is appended to data\collector.log
cd /d "%~dp0"
if not exist data mkdir data
echo ==== %date% %time% ==== >> data\collector.log
node scripts\football-collect.js >> data\collector.log 2>&1
