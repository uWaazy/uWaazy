# HANDOFF — HUB e ivLyrics
## Atualização de 2026-12-28 — White Iverson

> Apenas opções que vai ter é de a pessoa ver a tela encher o clipe que tá tocando no fundo do hub, opção de que se ele quiser colocar o áudio da música ou não, que tá tocando o videoclipe, mas sempre vem padrão desativado, ou aumentar e diminuir o blur. Provavelmente ele vai vir com 10% de blur ativado e sempre tá sincronizado com o tempo da música que eu tô ouvindo no hub, lá que tá mostrando em tempo real da música que eu tô ouvindo lá no hub, com o tempo real do clipe aqui, entendeu? Sempre sincronizado.

- O handler local retornou HTTP 200 para White Iverson, Post Malone, ISRC USUM71511528. O ivLyrics indicou início em 28,48 s sem cortes. O oEmbed confirmou título e canal. A outra rota marcou o resultado como decoy e foi descartada.
- api/music.js filtra metadados em matchesMusicVideo. index.html usa trackPosition e clipPosition, consulta a posição a cada 5 s e compara o player a cada 250 ms.
- Tela cheia/voltar, áudio inicialmente desligado e desfoque inicial de 10% (2 px). Sem seleção local ou Canvas de fundo. Sem candidato válido, volta o fundo normal.
- node --test tools/music-video.test.mjs passou nos 11 casos. node node_modules/hub-controls.cjs passou no Chromium com player simulado. git diff --check passou. Todos com exit code 0. Sem publicação.
- Falta conferir reprodução remota e latência no navegador de destino. Com a faixa aos 30 s no HUB, a posição esperada é 58,48 s no clipe.

## Histórico anterior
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
