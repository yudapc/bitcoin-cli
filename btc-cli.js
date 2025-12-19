#!/usr/bin/env node
const inquirer = require('inquirer').default;
const axios = require('axios');
const bitcoin = require('bitcoinjs-lib');
const bip39 = require('bip39');
const bip32 = require('bip32');
const ecc = require('tiny-secp256k1');
const ECPairFactory = require('ecpair').ECPairFactory;
const ECPair = ECPairFactory(ecc);

// Gunakan Bitcoin mainnet
const network = bitcoin.networks.bitcoin;

// Gunakan Bitcoin testnet jika ingin menguji
// const network = bitcoin.networks.testnet;

async function generateWallet() {
  const mnemonic = bip39.generateMnemonic();
  const seed = bip39.mnemonicToSeedSync(mnemonic);
  const root = bip32.fromSeed(seed, network);
  const account = root.derivePath("m/84'/0'/0'/0/0");
  const { address } = bitcoin.payments.p2wpkh({ pubkey: account.publicKey, network });

  const privateKey = account.toWIF();

  console.log('\n🔐 Wallet berhasil dibuat:');
  console.log('Mnemonic   :', mnemonic);
  console.log('Address    :', address);
  console.log('Private Key:', privateKey);
}

async function checkBalance() {
  const { address } = await inquirer.prompt({
    type: 'input',
    name: 'address',
    message: 'Masukkan Bitcoin address:'
  });

  try {
    const url = `https://blockstream.info/api/address/${address}`;
    const res = await axios.get(url);
    const balance = res.data.chain_stats.funded_txo_sum - res.data.chain_stats.spent_txo_sum;
    console.log(`\n💰 Saldo: ${balance/100000000} bitcoin`);
  } catch (err) {
    console.error('\n❌ Gagal mengambil saldo. Pastikan address valid dan koneksi internet aktif.');
  }
}

async function sendBitcoin() {
  const { privKey, toAddress, amount, fee } = await inquirer.prompt([
    { name: 'privKey', message: 'Masukkan private key (WIF):' },
    { name: 'toAddress', message: 'Masukkan alamat tujuan:' },
    { name: 'amount', message: 'Jumlah (satoshi):', validate: val => !isNaN(val) },
    { name: 'fee', message: 'Fee (satoshi):', default: 1000, validate: val => !isNaN(val) }
  ]);

  try {
    const keyPair = ECPair.fromWIF(privKey, network);
    
    // FIX 1: Gunakan p2wpkh (SegWit) agar cocok dengan generateWallet
    const { address: fromAddress } = bitcoin.payments.p2wpkh({ pubkey: keyPair.publicKey, network });

    console.log(`Mengambil UTXO dari: ${fromAddress}`); // Debugging check

    const utxos = (await axios.get(`https://blockstream.info/api/address/${fromAddress}/utxo`)).data;

    const psbt = new bitcoin.Psbt({ network });
    let totalInput = 0;

    for (const utxo of utxos) {
      if (totalInput >= +amount + +fee) break;

      // FIX 2: SegWit butuh 'witnessUtxo', bukan full hex tx lama
      // Kita perlu fetch value pastinya (biasanya sudah ada di object utxo dari API blockstream)
      // Tapi API blockstream UTXO object sudah punya value, jadi aman.
      
      psbt.addInput({
        hash: utxo.txid,
        index: utxo.vout,
        // PENTING: Untuk SegWit (P2WPKH), kita wajib menyertakan witnessUtxo
        witnessUtxo: {
          script: bitcoin.payments.p2wpkh({ pubkey: keyPair.publicKey, network }).output,
          value: utxo.value,
        },
      });

      totalInput += utxo.value;
    }

    if (totalInput < +amount + +fee) {
      console.error('\n❌ Saldo tidak mencukupi.');
      return;
    }

    psbt.addOutput({ address: toAddress, value: +amount });

    const change = totalInput - (+amount + +fee);
    if (change > 0) {
      // Kembalian dikirim ke alamat sendiri (Address Reuse - ok untuk simpel)
      psbt.addOutput({ address: fromAddress, value: change });
    }

    // Sign
    for (let i = 0; i < psbt.inputCount; i++) {
      psbt.signInput(i, keyPair);
    }

    psbt.validateSignaturesOfAllInputs();
    psbt.finalizeAllInputs();

    const txHex = psbt.extractTransaction().toHex();
    
    // Broadcast
    const txid = (await axios.post('https://blockstream.info/api/tx', txHex)).data;

    console.log(`\n🚀 Transaksi dikirim! TXID: ${txid}`);
  } catch (err) {
    console.error('\n❌ Gagal mengirim transaksi:', err.message || err);
    console.error(err); // Print full error log
  }
}

async function restoreWallet() {
  const { method } = await inquirer.prompt({
    type: 'list',
    name: 'method',
    message: 'Pilih metode restore:',
    choices: [
      { name: 'Dari Mnemonic', value: 'mnemonic' },
      // { name: 'Dari Private Key (WIF)', value: 'wif' },
    ],
  });

  if (method === 'mnemonic') {
    const { mnemonic } = await inquirer.prompt({
      type: 'input',
      name: 'mnemonic',
      message: 'Masukkan mnemonic (dipisahkan spasi):',
    });

    if (!bip39.validateMnemonic(mnemonic)) {
      console.error('\n❌ Mnemonic tidak valid.');
      return;
    }

    const seed = bip39.mnemonicToSeedSync(mnemonic);
    const root = bip32.fromSeed(seed, network);
    const account = root.derivePath("m/84'/0'/0'/0/0");
    const { address } = bitcoin.payments.p2wpkh({ pubkey: account.publicKey, network });
    const privateKey = account.toWIF();

    console.log('\n🔁 Wallet berhasil direstore dari mnemonic:');
    console.log('Address    :', address);
    console.log('Private Key:', privateKey);
  }

  if (method === 'wif') {
    const { wif } = await inquirer.prompt({
      type: 'input',
      name: 'wif',
      message: 'Masukkan private key (WIF):',
    });

    try {
      console.log(bitcoin.ECPair);
      // const keyPair = bitcoin.ECPair.fromWIF(wif, network);
      // const { address } = bitcoin.payments.p2wpkh({ pubkey: keyPair.publicKey, network });

      const keyPair = ECPair.fromWIF(wif, network);
      const address = bitcoin.payments.p2pkh({ pubkey: keyPair.publicKey, network }).address;

      console.log('\n🔁 Wallet berhasil direstore dari WIF:');
      console.log('Address:', address);
    } catch (err) {
      console.error('\n❌ Private key (WIF) tidak valid: ', err.message);
    }
  }
}


async function main() {
  while (true) {
    const { menu } = await inquirer.prompt({
      type: 'list',
      name: 'menu',
      message: 'Pilih menu:',
      choices: [
        { name: '1. Generate Bitcoin Wallet', value: 'generate' },
        { name: '2. Cek Saldo Wallet', value: 'balance' },
        { name: '3. Kirim Bitcoin', value: 'send' },
        { name: '4. Restore Wallet dari Mnemonic', value: 'restore' },
        { name: '5. Keluar', value: 'exit' },
      ],
    });

    if (menu === 'generate') await generateWallet();
    else if (menu === 'balance') await checkBalance();
    else if (menu === 'send') await sendBitcoin();
    else if (menu === 'restore') await restoreWallet();
    else break;

    console.log('\n-----------------------------\n');
  }
}

main();
