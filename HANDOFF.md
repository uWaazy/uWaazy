# HANDOFF — HUB e ivLyrics
2026-12-28 19:51 — sessão local

## Pedido
“minha ideia é: por video clipe de fundo do navegador utilizando https://github.com/ivLis-Studio/ivLyrics ele app do spicetify que tem como opção de video clip q ta tocando a musica no momento aparecer de fundo sincronizada com momento da musica muitas vezes a comunidade dele sincrozi o tempo certo por outros clips ou video q n vem sincronizados, queria por servidor que faz isso dele no meu fundo do HUB com opção de ocultar ou minimizar as infos que ta aparecendo do HUB só pra ver o clip/video da musica com opção de voltar

ja ta quase pronto isso praticamente apenas faça funcionara gr no hub”

## Medido
- api/music.js — videoMetadata e communityTimings consultam metadados de comunidade e correspondência automática. GET /api/music?recent=1&sync=1 executado pelo handler local com .env retornou 200. I Luv It trouxe zero vídeos comunitários e a rota automática sinalizou X-ivLyrics-Decoy 1.
- index.html — renderTrack, setYtClip, syncYt, syncVideo e focusVideo. Arquivo local selecionado vale para a faixa atual. A sincronização local assume a mesma edição do primeiro clipe comunitário quando presente.
- Sem etapa de build no package.json. node --check api/music.js, node node_modules/hub-api-test.mjs, node node_modules/hub-test.cjs e git diff --check saíram com código 0. Scripts temporários locais em node_modules. Quatro respostas simuladas da API, player remoto simulado, WebM sintético no Chromium, salto 3 s para 7 s, pausa, ocultação, volta por botão e Escape e troca de faixa.
- Sem publicação. Reprodução remota real pendente de uma faixa com metadados válidos.

## Próxima verificação
Com uma faixa que retorne current.timings preenchido, conferir o tempo exibido no HUB contra a posição do Spotify e testar Ocultar hub e Voltar ao hub.
